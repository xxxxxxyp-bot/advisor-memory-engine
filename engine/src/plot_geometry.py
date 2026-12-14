"""Read visible vector markers, plot bounds and numeric ticks in PDF page points.

No data coordinates are inferred here. In particular, a plot may extend past
the outer tick labels, and a category axis need not have any numeric ticks.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict

try:
    import pymupdf as fitz
except ImportError:
    import fitz


def _center(rect):
    return (rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2


def _visible_paths(page, clip):
    # A Form XObject may include a whole sheet of plots, placed several times
    # under different clipping masks. Flattened get_drawings() repeats invisible
    # siblings. Extended paths expose the effective scissor at each level.
    stack = []
    for path in page.get_cdrawings(extended=True):
        del stack[path['level']:]
        if path['type'] in ('clip', 'group'):
            bounds = fitz.Rect(path.get('scissor') or path['rect'])
            stack.append(bounds & (stack[-1] if stack else clip))
            continue
        rect = fitz.Rect(path['rect'])
        if _center(rect) in (stack[-1] if stack else clip):
            yield path, rect


def _box(items):
    if len(items) == 1 and items[0][0] in ('re', 'qu'):
        return True
    if len(items) != 4 or any(item[0] != 'l' for item in items):
        return False
    return all(abs(a[0]-b[0]) < .01 or abs(a[1]-b[1]) < .01 for _, a, b in items)


def _primitives(page, clip):
    frames, marks, strokes = [], [], []
    for path, rect in _visible_paths(page, clip):
        items = path['items']
        if len(items) == 1 and items[0][0] == 'l':
            strokes.append(rect)
            continue
        square = _box(items)
        if square and min(rect.width, rect.height) >= 18 and rect in clip:
            frames.append(rect)
            continue
        if square and min(rect.width, rect.height) < 1:
            # Some exporters draw the zero gridline as a narrow filled strip.
            strokes.append(rect)
            continue
        if not rect.height or not 0.75 <= rect.width/rect.height <= 1.33:
            continue
        if not square and not (len(items) == 4 and all(i[0] == 'c' for i in items)):
            continue
        color = path.get('fill') if path.get('fill_opacity', 1) else None
        if not color or min(color) > 0.95:
            color = path.get('color') if path.get('stroke_opacity', 1) else None
        if not color or len(color) != 3 or min(color) > 0.95:
            continue
        rgb = '#' + ''.join(f'{round(c*255):02x}' for c in color)
        marks.append((rgb, 'square' if square else 'circle', rect))
    if not marks:
        return frames, marks, strokes
    # Also accept axes stroked separately and sharing a bottom-left corner.
    # Index by baseline rather than comparing all pairs in a dense grid.
    vertical = defaultdict(list)
    for line in strokes:
        if line.height >= 18 and line.width < .01:
            vertical[round(line.y1)].append(line)
    for x in strokes:
        if x.width < 18 or x.height >= .01:
            continue
        rows = {round(x.y1-.2), round(x.y1+.2)}
        for y in (line for row in sorted(rows) for line in vertical.get(row, ())):
            if abs(x.x0-y.x0) < .2 and abs(x.y1-y.y1) < .2:
                frame = fitz.Rect(x.x0, y.y0, x.x1, x.y1)
                if frame in clip:
                    frames.append(frame)
    return frames, marks, strokes


def _labels(page, clip):
    # Retain the default text clipping flags. Stripping them can resurrect
    # text from unrelated hidden panels. A superscript 0 in 10^0 is not 100.
    for block in page.get_text('dict', clip=clip, flags=fitz.TEXTFLAGS_TEXT)['blocks']:
        for line in block.get('lines', []):
            spans = line['spans']
            label = ''.join(s['text'] for s in spans).strip().replace('−', '-')
            if (len(spans) == 2 and spans[0]['text'].strip() == '10' and
                    spans[1]['flags'] & fitz.TEXT_FONT_SUPERSCRIPT):
                label = '10^' + spans[1]['text'].strip().replace('−', '-')
            if re.fullmatch(r'10\^[+-]?\d+', label):
                exponent = float(label[3:])
                if not -307 <= exponent <= 307:
                    continue
                value = 10.0 ** exponent
            elif re.fullmatch(r'[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?', label):
                value = float(label)
            else:
                continue
            if math.isfinite(value):
                yield fitz.Rect(line['bbox']), label, value


def _ticks(frame, labels, strokes):
    # Align text centers to nearby physical tick strokes where present.
    guides = {'x': [frame.x0, frame.x1], 'y': [frame.y0, frame.y1]}
    for line in strokes:
        if line.width < .01 and abs(line.y1-frame.y1) < .2 and line.height < frame.height/10:
            guides['x'].append(line.x0)
        if line.height < .01 and abs(line.x0-frame.x0) < .2 and line.width < frame.width/10:
            guides['y'].append(line.y0)
        if line.height < 1 and abs(line.x0-frame.x0) < .2 and abs(line.x1-frame.x1) < .2:
            guides['y'].append(_center(line)[1])
    result = {'x': [], 'y': []}
    for box, label, value in labels:
        x, y = _center(box)
        gap = box.height
        if frame.x0-1 < x < frame.x1+1 and -1 < box.y0-frame.y1 < gap*1.5:
            axis, position = 'x', x
        elif frame.y0-1 < y < frame.y1+1 and -1 < frame.x0-box.x1 < gap*1.5:
            axis, position = 'y', y
        else:
            continue
        nearest = min(guides[axis], key=lambda v: abs(v-position))
        if abs(nearest-position) < min(1, gap*.12):
            position = nearest
        result[axis].append({'label': label, 'value': value, 'position': round(position, 4)})
    for axis, ticks in result.items():
        ticks.sort(key=lambda tick: tick['position'])
        steps = [b['value']-a['value'] for a, b in zip(ticks, ticks[1:])]
        if (not steps or len({tick['position'] for tick in ticks}) != len(ticks)
                or not (all(d > 0 for d in steps) or all(d < 0 for d in steps))):
            result[axis] = []
    return result


def _series(frame, marks):
    groups = defaultdict(list)
    # Include markers centered on axes. PyMuPDF normally excludes points on
    # the bottom and right edges of a rectangle.
    padded = frame + (-.25, -.25, .25, .25)
    for color, shape, rect in marks:
        center = _center(rect)
        if center in padded and max(rect.width, rect.height) < min(frame.width, frame.height)/8:
            groups[color, shape].append([round(coord, 4) for coord in center])
    return [{'color': color, 'shape': shape, 'points': sorted(points)}
            for (color, shape), points in groups.items() if len(points) >= 3]


def measure(page, clip):
    """Extract one unambiguous marked plot. Return {} for unsupported panels."""
    clip = fitz.Rect(clip) & page.rect
    if clip.is_empty or page.rotation:
        return {}
    frames, marks, strokes = _primitives(page, clip)
    if not marks or not frames:
        return {}
    labels = list(_labels(page, clip))
    candidates = []
    for frame in frames:
        if any(max(abs(a-b) for a, b in zip(frame, prev['frame'])) < .25 for prev in candidates):
            continue  # Separate fill and stroke for the same plot frame.
        series = _series(frame, marks)
        if not series:
            continue
        ticks = _ticks(frame, labels, strokes)
        if ticks['x'] or ticks['y']:
            candidates.append({'source': 'vector', 'frame': [round(c, 4) for c in frame],
                               'series': series, 'ticks': ticks})
    return candidates[0] if len(candidates) == 1 else {}
