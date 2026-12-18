"""Local PDF measurements for paper lint. Never export prose, OCR words or pixels.

Coordinates are unrotated PyMuPDF page points, measured from the top left.
The only optional tool is a local Tesseract executable with English data.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from bisect import bisect_left, bisect_right
from statistics import median

try:
    import pymupdf as fitz
except ImportError:
    import fitz


CAPTION = re.compile(r"^(?:fig(?:ure)?\.?|图)\s*([A-Z]?[0-9]+(?:[.-][0-9]+)*)"
                     r"(?![0-9A-Za-z(（]|[.-][0-9])", re.I | re.ASCII)
REFERENCE = re.compile(r"^\s*(?:[,(，]|shows?\b|illustrates?\b|depicts?\b|presents?\b|"
                       r"describes?\b|summarizes?\b|defines?\b|所示|中|显示)", re.I)
PANEL = re.compile(r"\([a-zA-Z0-9]\)")


def box(rect):
    return [round(p, 3) for p in rect]


def image_regions(page, bounds):
    # TEXTFLAGS_DICT keeps clipping paths. Without them a single cropped panel
    # can produce hundreds of invisible siblings from a reused PDF Form.
    # Expand only the page boundary, so partially overflowing objects retain
    # their true extent. Explicit clipping paths still apply.
    tp = page.get_textpage(clip=fitz.INFINITE_RECT(), flags=fitz.TEXTFLAGS_DICT)
    for idx, img in enumerate(tp.extractIMGINFO(hashes=True), 1):
        rect = fitz.Rect(img['bbox'])
        if rect.width < .01 or rect.height < .01 or not rect.intersects(bounds):
            continue
        matrix = fitz.Matrix(img['transform'])
        item = dict(kind='image', id=f'img{idx}', box=box(rect))
        # A skewed image's axis-aligned box does not define its resolution.
        if min(abs(matrix.a) + abs(matrix.d), abs(matrix.b) + abs(matrix.c)) < .001:
            unit = fitz.Rect(0, 0, 1, 1)
            crop = (rect * ~matrix) & unit
            pixels = tuple(round(x * n) for x, n in zip(crop, [img['width'], img['height']] * 2))
            w, h = pixels[2] - pixels[0], pixels[3] - pixels[1]
            if min(w, h) < 1:
                continue
            if abs(matrix.b) > abs(matrix.a):
                w, h = h, w
            # Different crops of a shared bitmap are not duplicate panels.
            digest = hashlib.sha256(img['digest'] + str(pixels).encode('ascii')).hexdigest()
            item.update(pixel_width=w, pixel_height=h, hash=digest)
        yield item


def visible_lines(page, bounds):
    data = page.get_text('dict', clip=fitz.INFINITE_RECT(), flags=fitz.TEXTFLAGS_TEXT)
    for block in data['blocks']:
        for line in block.get('lines', []):
            spans = [s for s in line['spans'] if s.get('alpha', 255) > 0 and
                     (s.get('char_flags', 16) & 24 or s['text'].isspace())]
            text = ''.join(s['text'] for s in spans).strip()
            rect = fitz.Rect(line['bbox'])
            if text and rect.intersects(bounds) and min(rect.width, rect.height) >= .01:
                yield rect, text, spans


def captions(lines):
    # A justified caption can be split into a separate line per word.
    for i, (rect, text, spans) in enumerate(lines):
        if not text.lower().startswith(('fig', '图')):
            continue
        row = fitz.Rect(rect)
        for other, word, _ in lines[i + 1:]:
            if abs(other.y0 - row.y0) > 2 or not -1 <= other.x0 - row.x1 <= 3 * row.height:
                break
            row |= other
            text += ' ' + word
        match = CAPTION.match(text)
        if match and not REFERENCE.match(text[match.end():]):
            yield match[1], row, spans[0]


def graphic_boxes(page, bounds):
    # Prefer outer group/clip rectangles over the individual strokes in them.
    # Ungrouped diagrams (e.g. TikZ) contribute their component rectangles.
    enclosed = None
    for path in page.get_cdrawings(extended=True):
        if enclosed is not None and path['level'] > enclosed:
            continue
        enclosed = None
        rect = fitz.Rect(path.get('scissor') or path['rect']) & bounds
        if rect.width < 12 or rect.height < 10 or rect.get_area() > .9 * bounds.get_area():
            continue
        if path['type'] in ('clip', 'group'):
            enclosed = path['level']
        yield rect


def figure_box(caption, graphics):
    # Only contiguous panels in the caption's column, stopping at white gaps.
    candidates = sorted((r for r in graphics if r.y1 <= caption.y0 + 2 and
                         min(caption.x1, r.x1) - max(caption.x0, r.x0) >
                         .2 * min(caption.width, r.width)), key=lambda r: -r.y1)
    region = fitz.Rect()
    for r in candidates:
        if region.is_empty:
            if caption.y0 - r.y1 > max(36, 3 * caption.height):
                break
        elif region.y0 - r.y1 > 30:
            break
        region |= r
    return region


def vector_labels(lines, region):
    for rect, text, spans in lines:
        if ((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2) not in region:
            continue
        # Ignore standalone math and script runs. In particular, retaining the
        # exponent of a log tick or the index of a variable biases the minimum.
        if re.search(r"[=∑Σ∫≤≥√]", text):
            continue
        main = [s for s in spans if s['text'].strip() and s['size'] > 0 and
                not s['flags'] & fitz.TEXT_FONT_SUPERSCRIPT and
                not re.search('math|cmmi|cmsy|cmex|symbol', s['font'], re.I)]
        if not main:
            continue
        size = max(s['size'] for s in main)
        label = ''.join(s['text'] for s in main if s['size'] >= .9 * size)
        if (PANEL.fullmatch(label) or re.search(r"[A-Za-z\u4e00-\u9fff]{2}", label)
                or re.fullmatch(r"[-+−]?[0-9]+(?:\.[0-9]+)?", label)):
            yield size, rect & region


def estimate_ocr(tsv, pix, scale, region, derotate):
    samples = []
    for line in tsv.splitlines():
        fields = line.split('\t')
        if len(fields) != 12 or fields[0] != '5' or float(fields[10]) < 80:
            continue
        x, y, w, h = map(int, fields[6:10])
        word = fields[11].strip('.,:;')
        if h < 8 or not re.fullmatch(r"[A-Za-z]{3,}|[0-9]+(?:\.[0-9]+)?", word):
            continue
        # Approximate ink-to-em ratios. Full-height Latin capitals/digits and
        # ascenders differ from lowercase x-height and from descenders.
        tall = bool(re.search(r"[A-Z0-9bdfhiklt]", word))
        descender = bool(re.search("[gjpqy]", word))
        ratio = .90 if tall and descender else .70 if tall or descender else .51
        em = h / ratio
        if not .22 <= w / (len(word) * em) <= .95:
            continue
        r = fitz.Rect(pix.x + x, pix.y + y, pix.x + x + w, pix.y + y + h) / scale
        visible = (r * derotate) & region
        if min(visible.width, visible.height) >= .01:
            samples.append((em / scale, visible))
    # Ignore isolated small detections. Require a repeated group of similar
    # estimates starting at the lower decile. Isolated points below the first
    # supported size group can be chart symbols misread as numbers.
    samples.sort(key=lambda item: item[0])
    sizes = [s for s, _ in samples]

    def peers(size):
        return bisect_left(sizes, .85 * size), bisect_right(sizes, 1.15 * size)

    for idx in range(len(samples) // 10, (len(samples) + 1) // 2):
        start, end = peers(sizes[idx])
        if end - start >= 3:
            value = median(sizes[start:end])
            nearest = min(samples[start:end], key=lambda pair: abs(pair[0] - value))[1]
            labels = []
            for i, (size, rect) in enumerate(samples):
                left, right = peers(size)
                if start <= i < end or right - left >= 3:
                    labels.append((size, rect))
            return value, nearest, end - start, labels
    return None


def raster_measurement(page, region, tesseract):
    if not tesseract:
        return None
    scale = min(5.3, 2100 / max(region.width, region.height))
    try:
        pix = page.get_pixmap(clip=region * page.rotation_matrix, colorspace=fitz.csGRAY,
                              matrix=fitz.Matrix(scale, scale), annots=False)
        out = subprocess.run([tesseract, 'stdin', 'stdout', '-l', 'eng', '--psm', '11',
                              '--dpi', str(round(72 * scale)), 'tsv'],
                             input=pix.tobytes('pnm'), capture_output=True, timeout=12,
                             check=True, env={**os.environ, 'OMP_THREAD_LIMIT': '1'})
        return estimate_ocr(out.stdout.decode('utf8', 'replace'), pix, scale, region,
                            page.derotation_matrix)
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError):
        return None


def figure_regions(page, bounds, lines, images, tesseract):
    found = list(captions(lines))
    if not found:
        return
    bitmaps = [fitz.Rect(item['box']) & bounds for item in images]
    graphics = bitmaps + list(graphic_boxes(page, bounds))
    ids = {}
    for number, caption, first in found:
        region = figure_box(caption, graphics)
        if region.is_empty and not first['flags'] & fitz.TEXT_FONT_BOLD:
            continue
        ids[number] = ids.get(number, 0) + 1
        name = number if ids[number] == 1 else f'{number}~{ids[number]}'
        item = dict(id=name, kind='figure', box=box(caption if region.is_empty else region),
                    caption_box=box(caption), caption_font_pt=round(first['size'], 3),
                    method='unknown', confidence='unknown', samples=0, font_estimated=False)
        labels = list(vector_labels(lines, region))
        if labels:
            size, label = min(labels, key=lambda pair: pair[0])
            item.update(method='vector', min_font_pt=round(size, 3), label_box=box(label),
                        samples=len(labels), confidence='high')
        elif any((r & region).get_area() > 0 for r in bitmaps):
            estimate = raster_measurement(page, region, tesseract)
            if estimate:
                size, label, count, labels = estimate
                item.update(method='raster', min_font_pt=round(size, 2), label_box=box(label),
                            samples=count, confidence='medium' if count >= 5 else 'low',
                            font_estimated=True)
        # Export all supported positions so a caller can highlight every
        # affected label at its chosen threshold without rerunning OCR.
        digits = 2 if item['font_estimated'] else 3
        item['labels'] = [dict(box=box(r), font_pt=round(s, digits)) for s, r in labels]
        yield item


def extract_page(page, tesseract):
    bounds = page.rect * page.derotation_matrix
    lines = list(visible_lines(page, bounds))
    images = list(image_regions(page, bounds))
    regions = [dict(kind='text', id=f'text{i}', box=box(rect))
               for i, (rect, _, _) in enumerate(lines, 1)]
    regions.extend(images)
    regions.extend(figure_regions(page, bounds, lines, images, tesseract))
    return dict(page=page.number + 1, width=round(bounds.width, 3),
                height=round(bounds.height, 3), regions=regions)


def extract(path):
    tesseract = shutil.which('tesseract')
    with fitz.open(path) as doc:
        if not doc.is_pdf or doc.needs_pass or not len(doc):
            raise ValueError('Expected a readable, unlocked PDF with at least one page')
        return {'pages': [extract_page(p, tesseract) for p in doc]}


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python lint_extract.py PATH.pdf')
    fitz.TOOLS.mupdf_display_errors(False)
    fitz.TOOLS.mupdf_display_warnings(False)
    json.dump(extract(sys.argv[1]), sys.stdout, separators=(',', ':'), allow_nan=False)
