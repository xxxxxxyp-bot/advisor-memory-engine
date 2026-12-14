"""Locate captioned figures from the original PDF. Geometry stays in page points."""
import re
from pathlib import Path
try:
    import pymupdf as fitz
except ImportError:
    import fitz

CAPTION = re.compile(r"^(?:fig(?:ure)?\.?|图)\s*(\d+(?:[.-]\d+)*)\b", re.I)
TABLE = re.compile(r"^(?:table|表)\s*\d", re.I)


def table_rows(page, blocks):
    """Read explicit rows of measured values at stated thresholds, ignoring CIs."""
    out = []
    words = page.get_text("words")
    for box, text in blocks:
        if not TABLE.match(text):
            continue
        # Stay inside this column and do not cross the following caption.
        end = min([b.y0 for b, s in blocks if b.y0 > box.y1 and
                   abs(b.x0 - box.x0) < 12 and (TABLE.match(s) or CAPTION.match(s))] + [page.rect.height])
        line_words = [w for w in words if box.x0 - 4 <= w[0] <= box.x1 + 4 and box.y1 < w[1] < end]
        for w in line_words:
            if w[4].lower() not in ("at", "≤", "≥", "<", ">"):
                continue
            mid = (w[1] + w[3]) / 2
            row = sorted([z for z in line_words if abs((z[1] + z[3]) / 2 - mid) < 2], key=lambda z: z[0])
            line = ' '.join(z[4] for z in row)
            match = re.match(r"(.+?)(?:at|[≤≥<>])\s*(\d+(?:\.\d+)?)\s*([a-zA-Z°µ]+)\s+((?:\d+(?:\.\d+)?\s*)+)$", line, re.I)
            if match and len(match[4].split()) > 1:
                out.append(dict(label=text, text=line, x=float(match[2]), unit=match[3],
                                values=[float(n) for n in match[4].split()]))
    return out


def extract_regions(doc, folder):
    from plot_geometry import measure
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    results = []
    for page in doc:
        if page.rotation:
            continue  # rotating the clip without the axes would give invalid measurements
        blocks = [(fitz.Rect(b[:4]), b[4].strip()) for b in page.get_text('blocks') if b[6] == 0]
        tables = table_rows(page, blocks)
        for i, (caption, text) in enumerate(blocks):
            match = CAPTION.match(text)
            if not match:
                continue
            # A multi-line body paragraph or the previous caption marks the top.
            top = max([b.y1 for b, s in blocks if b.y1 < caption.y0 and
                       min(caption.x1, b.x1) - max(caption.x0, b.x0) > .4 * caption.width and
                       (CAPTION.match(s) or TABLE.match(s) or len(s.split()) >= 16)] + [0])
            region = fitz.Rect(caption.x0 - 5, top + 1, caption.x1 + 5, caption.y0 - 1) & page.rect
            if region.height < 36 or region.width < 36:
                continue
            try:
                geometry = measure(page, region)
            except (RuntimeError, ValueError, ArithmeticError, IndexError):
                geometry = {}
            if not geometry.get('series'):
                continue
            frame = geometry.get('frame')
            if frame:
                f = fitz.Rect(frame)
                # Keep tick labels, panel marks and statistics just outside the axes.
                region &= fitz.Rect(f.x0 - 58, f.y0 - 42, f.x1 + 55, f.y1 + 63)
            if region.is_empty:
                continue
            name = f"crop-{page.number+1}-{i}.png"
            zoom = min(7.5, 2400 / max(region.width, region.height))
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=region, annots=False, alpha=False)
            pix.save(str(folder / name))
            nearby = [(list(b), s) for b, s in blocks if region.contains(b.tl) and b.y1 <= region.y1+1]
            sub = [s for b,s in nearby if re.fullmatch(r'\([A-Za-z]\)',s) and frame and b[3] < frame[1]]
            label = 'Fig. ' + match[1] + (sub[0] if len(sub) == 1 else '')
            results.append(dict(page=page.number+1, caption=text, label=label, file=name,
                                clip=list(region), width=pix.width, height=pix.height, geometry=geometry,
                                labels=[s for _,s in nearby], tableRows=tables))
    return results
