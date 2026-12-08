"""Dual-channel Mac annotated PDF parser and paired review extractor."""

from __future__ import annotations

import colorsys
import hashlib
import json
from pathlib import Path
from typing import Any

import pymupdf as fitz
from PIL import Image

MARKUP_TYPES = {"Highlight", "Underline", "Squiggly", "StrikeOut"}
NOTE_TYPES = {"Text", "FreeText", "Caret"}
VISUAL_TYPES = {"Ink", "Line", "Square", "Circle", "Polygon", "PolyLine", "Stamp"}
PAIR_SUFFIXES = (".review.txt", ".review.md", "_review.txt", "_review.md")


def _norm_ws(text: str) -> str:
    return " ".join((text or "").split())


def classify_color(rgb: tuple[float, float, float] | list[float] | None) -> str:
    """Map PyMuPDF RGB [0..1] tuple to a coarse semantic color name."""
    if not rgb or len(rgb) < 3:
        return "unknown"
    r, g, b = [max(0.0, min(1.0, float(c))) for c in rgb[:3]]
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    if v < 0.22 and s < 0.25:
        return "gray"
    if s < 0.18:
        return "gray"
    deg = h * 360.0
    if deg < 18.0 or deg >= 330.0:
        return "red"
    if deg < 42.0:
        return "orange"
    if deg < 72.0:
        return "yellow"
    if deg < 165.0:
        return "green"
    if deg < 260.0:
        return "blue"
    return "purple"


def infer_polarity_hint(annot_type: str, color: str, comment: str) -> str:
    """Infer coarse polarity hint from annotation type, color, and comment text."""
    low = (comment or "").lower()
    if any(k in low for k in ("pass", "lgtm", "well done", "clear", "nice", "good", "豁免", "可接受", "清晰", "扎实")):
        return "PASS"
    if any(k in low for k in ("block", "fatal", "reject", "missing baseline", "no ablation", "硬伤", "致命", "缺失", "不公平", "拒")):
        return "BLOCK"
    if annot_type == "StrikeOut" or color in ("red", "orange"):
        return "BLOCK"
    if color == "green":
        return "PASS"
    return "QUESTION"


def _extract_quad_rects(annot: fitz.Annotation, page_rect: fitz.Rect) -> list[fitz.Rect]:
    verts = getattr(annot, "vertices", None) or []
    rects: list[fitz.Rect] = []
    if len(verts) >= 4:
        for i in range(0, len(verts) - 3, 4):
            pts = verts[i : i + 4]
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            r = fitz.Rect(min(xs), min(ys), max(xs), max(ys)) & page_rect
            if not r.is_empty and r.width > 0.5 and r.height > 0.5:
                rects.append(r)
    if not rects:
        r = fitz.Rect(annot.rect) & page_rect
        if not r.is_empty:
            rects.append(r)
    return rects


def _extract_words_in_rects(words: list[tuple], rects: list[fitz.Rect]) -> str:
    if not words or not rects:
        return ""
    selected: list[tuple[float, float, str]] = []
    seen_idx: set[int] = set()
    for rect in rects:
        # Shrink vertically slightly so adjacent lines do not accidentally collide
        tol_x = 1.5
        tol_y = max(0.5, rect.height * 0.15)
        probe = fitz.Rect(rect.x0 - tol_x, rect.y0 + tol_y, rect.x1 + tol_x, rect.y1 - tol_y)
        if probe.is_empty:
            probe = rect
        for idx, w in enumerate(words):
            if idx in seen_idx:
                continue
            wr = fitz.Rect(w[0], w[1], w[2], w[3])
            if wr.intersects(probe):
                seen_idx.add(idx)
                selected.append((w[1], w[0], str(w[4])))
    selected.sort(key=lambda item: (round(item[0], 1), item[1]))
    return _norm_ws(" ".join(item[2] for item in selected))


def _surrounding_context(blocks: list[tuple], target_rect: fitz.Rect, max_chars: int = 900) -> str:
    text_blocks = [b for b in blocks if len(b) >= 5 and isinstance(b[4], str) and _norm_ws(b[4])]
    if not text_blocks:
        return ""
    cx = (target_rect.x0 + target_rect.x1) / 2.0
    cy = (target_rect.y0 + target_rect.y1) / 2.0

    def dist(b: tuple) -> tuple[int, float]:
        br = fitz.Rect(b[0], b[1], b[2], b[3])
        if br.intersects(target_rect + (-24, -24, 24, 24)):
            return (0, 0.0)
        bx = (br.x0 + br.x1) / 2.0
        by = (br.y0 + br.y1) / 2.0
        return (1, ((bx - cx) ** 2 + (by - cy) ** 2) ** 0.5)

    ranked = sorted(text_blocks, key=dist)
    picked: list[str] = []
    total = 0
    for b in ranked[:4]:
        s = _norm_ws(b[4])
        if not s:
            continue
        if total + len(s) + 1 > max_chars and picked:
            break
        picked.append(s)
        total += len(s) + 1
    return " ".join(picked)[:max_chars].strip()


def _merge_rects(rects: list[fitz.Rect], dilate: float = 28.0) -> list[fitz.Rect]:
    n = len(rects)
    if n == 0:
        return []
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    expanded = [fitz.Rect(r.x0 - dilate, r.y0 - dilate, r.x1 + dilate, r.y1 + dilate) for r in rects]
    for i in range(n):
        for j in range(i + 1, n):
            if expanded[i].intersects(expanded[j]):
                union(i, j)

    groups: dict[int, list[fitz.Rect]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(rects[i])

    merged: list[fitz.Rect] = []
    for grp in groups.values():
        u = fitz.Rect(grp[0])
        for r in grp[1:]:
            u |= r
        merged.append(u)
    merged.sort(key=lambda r: (round(r.y0, 1), round(r.x0, 1)))
    return merged


def _expand_crop_rect(cluster: fitz.Rect, page_rect: fitz.Rect, pad_x: float = 90.0, pad_y: float = 110.0) -> fitz.Rect:
    r = fitz.Rect(cluster.x0 - pad_x, cluster.y0 - pad_y, cluster.x1 + pad_x, cluster.y1 + pad_y)
    if r.height < 220.0:
        delta = (220.0 - r.height) / 2.0
        r.y0 -= delta
        r.y1 += delta
    if r.width < 280.0:
        delta = (280.0 - r.width) / 2.0
        r.x0 -= delta
        r.x1 += delta
    return r & page_rect


def _render_crop_png(
    page: fitz.Page,
    clip_rect: fitz.Rect,
    out_path: Path,
    dpi: int = 180,
    max_side: int = 1400,
) -> tuple[int, int]:
    zoom = dpi / 72.0
    pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip_rect, alpha=False)
    img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    w, h = img.size
    longest = max(w, h)
    if longest > max_side:
        scale = max_side / float(longest)
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG")
    return img.size


def _detect_flattened_clusters(
    page: fitz.Page,
    clean_page: fitz.Page | None = None,
    dpi: int = 72,
    max_crops: int = 3,
) -> list[fitz.Rect]:
    """Detect non-grayscale pen strokes / flattened highlights without external array libs."""
    scale = dpi / 72.0
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    w, h = pix.width, pix.height
    raw = pix.samples

    clean_raw: bytes | None = None
    if clean_page is not None:
        cpix = clean_page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        if cpix.width == w and cpix.height == h:
            clean_raw = cpix.samples

    ignore_rects: list[fitz.Rect] = []
    if clean_raw is None:
        for img_info in page.get_images(full=False) or []:
            try:
                for ir in page.get_image_rects(img_info[0]) or []:
                    r = fitz.Rect(ir) & page.rect
                    if not r.is_empty:
                        ignore_rects.append(r)
            except Exception:
                continue
        for lk in page.get_links() or []:
            frm = lk.get("from")
            if frm:
                r = fitz.Rect(frm) & page.rect
                if not r.is_empty:
                    ignore_rects.append(r)

    cell = 4
    gw = max(1, (w + cell - 1) // cell)
    gh = max(1, (h + cell - 1) // cell)
    active_cells: set[tuple[int, int]] = set()
    cell_redness: dict[tuple[int, int], float] = {}

    for cy in range(gh):
        y0 = cy * cell
        y1 = min(h, y0 + cell)
        pt_y = (y0 + y1) * 0.5 / scale
        for cx in range(gw):
            x0 = cx * cell
            x1 = min(w, x0 + cell)
            if ignore_rects:
                pt_x = (x0 + x1) * 0.5 / scale
                if any(ir.contains(fitz.Point(pt_x, pt_y)) for ir in ignore_rects):
                    continue
            hits = 0
            red_score = 0.0
            for py in range(y0, y1):
                row_off = (py * w + x0) * 3
                for px in range(x0, x1):
                    r = raw[row_off]
                    g = raw[row_off + 1]
                    b = raw[row_off + 2]
                    if clean_raw is not None:
                        dr = abs(r - clean_raw[row_off])
                        dg = abs(g - clean_raw[row_off + 1])
                        db = abs(b - clean_raw[row_off + 2])
                        if max(dr, dg, db) >= 28:
                            hits += 1
                            red_score += max(dr, dg, db)
                    else:
                        chroma = max(r, g, b) - min(r, g, b)
                        # Pen/highlighter strokes: saturated red/orange/pink/magenta ink
                        is_pen_ink = (
                            chroma >= 55
                            and min(r, g, b) < 220
                            and ((r >= g + 40 and r >= b + 35) or (b >= r + 50 and b >= g + 30))
                        )
                        if is_pen_ink:
                            hits += 1
                            red_score += float(chroma)
                    row_off += 3
            if hits >= 2:
                active_cells.add((cx, cy))
                cell_redness[(cx, cy)] = red_score / hits

    if not active_cells:
        return []

    # BFS over coarse grid (dilation radius 4 cells = ~16pt)
    visited: set[tuple[int, int]] = set()
    clusters: list[tuple[float, fitz.Rect]] = []
    radius = 4
    page_area = float(max(1.0, page.rect.width * page.rect.height))

    for start in sorted(active_cells):
        if start in visited:
            continue
        stack = [start]
        visited.add(start)
        comp: list[tuple[int, int]] = []
        while stack:
            cx, cy = stack.pop()
            comp.append((cx, cy))
            for dy in range(-radius, radius + 1):
                for dx in range(-radius, radius + 1):
                    nb = (cx + dx, cy + dy)
                    if nb in active_cells and nb not in visited:
                        visited.add(nb)
                        stack.append(nb)

        if len(comp) < 4:
            continue
        min_cx = min(c[0] for c in comp)
        max_cx = max(c[0] for c in comp)
        min_cy = min(c[1] for c in comp)
        max_cy = max(c[1] for c in comp)
        rect = fitz.Rect(
            (min_cx * cell) / scale,
            (min_cy * cell) / scale,
            min(page.rect.width, ((max_cx + 1) * cell) / scale),
            min(page.rect.height, ((max_cy + 1) * cell) / scale),
        ) & page.rect
        if rect.is_empty or rect.width < 12 or rect.height < 12:
            continue
        box_cells = max(1, (max_cx - min_cx + 1) * (max_cy - min_cy + 1))
        fill_ratio = len(comp) / float(box_cells)
        area_ratio = (rect.width * rect.height) / page_area

        # When clean diff isn't present, skip huge solid colorful photographs
        if clean_raw is None and (area_ratio > 0.42 or fill_ratio > 0.48):
            continue
        avg_score = sum(cell_redness.get(c, 0.0) for c in comp) / len(comp)
        clusters.append((avg_score * min(len(comp), 40), rect))

    clusters.sort(key=lambda item: item[0], reverse=True)
    merged = _merge_rects([r for _, r in clusters[: max_crops * 2]], dilate=24.0)
    return merged[:max_crops]


def _find_paired_review(pdf_path: Path, explicit_review_path: Path | None = None) -> tuple[str, str] | None:
    if explicit_review_path and explicit_review_path.is_file():
        return str(explicit_review_path), explicit_review_path.read_text(encoding="utf-8", errors="replace").strip()
    for suf in PAIR_SUFFIXES:
        cand = pdf_path.with_name(pdf_path.stem + suf)
        if cand.is_file():
            txt = cand.read_text(encoding="utf-8", errors="replace").strip()
            if txt:
                return str(cand), txt
    return None


def _collect_pdf_paths(input_path: Path) -> list[Path]:
    if input_path.is_file():
        return [input_path] if input_path.suffix.lower() == ".pdf" else []
    if input_path.is_dir():
        return sorted(p for p in input_path.rglob("*.pdf") if p.is_file())
    raise FileNotFoundError(f"Input path does not exist: {input_path}")


def extract_annotations_bundle(
    input_path: str | Path,
    out_dir: str | Path,
    *,
    detect_flattened: bool = True,
    privacy_mode: str = "standard",
    clean_pdf_path: str | Path | None = None,
    review_text_path: str | Path | None = None,
    max_flattened_crops_per_page: int = 3,
    max_crops_per_doc: int = 30,
    crop_dpi: int = 180,
) -> dict[str, Any]:
    """Parse PDF(s) across structured annotations, visual strokes/flattened marks, and paired reviews."""
    in_path = Path(input_path).expanduser().resolve()
    out_path = Path(out_dir).expanduser().resolve()
    crops_dir = out_path / "crops"
    out_path.mkdir(parents=True, exist_ok=True)
    crops_dir.mkdir(parents=True, exist_ok=True)

    pdfs = _collect_pdf_paths(in_path)
    if not pdfs:
        raise ValueError(f"No PDF files found under {in_path}")

    redacted = privacy_mode == "redact_excerpts"
    clean_doc = None
    if clean_pdf_path:
        clean_p = Path(clean_pdf_path).expanduser().resolve()
        if clean_p.is_file():
            clean_doc = fitz.open(str(clean_p))

    explicit_rev = Path(review_text_path).expanduser().resolve() if review_text_path else None

    documents: list[dict[str, Any]] = []
    structured_annotations: list[dict[str, Any]] = []
    visual_crops: list[dict[str, Any]] = []
    paired_reviews: list[dict[str, Any]] = []
    page_texts_index: dict[str, str] = {}

    try:
        for pdf_file in pdfs:
            doc = fitz.open(str(pdf_file))
            doc_hash = hashlib.sha256(str(pdf_file).encode("utf-8")).hexdigest()[:10]
            doc_id = f"doc_{doc_hash}"
            raw_title = (doc.metadata or {}).get("title") or pdf_file.stem
            doc_label = f"[REDACTED:{doc_id}]" if redacted else raw_title

            doc_struct_count = 0
            doc_crop_count = 0
            doc_pages = len(doc)

            doc_has_struct_notes = False
            doc_has_ink = False
            if detect_flattened and doc_pages > 20 and clean_doc is None:
                for p in doc:
                    for a in (p.annots() or []):
                        at = a.type[1] if a.type and len(a.type) > 1 else ""
                        if at in MARKUP_TYPES or at in NOTE_TYPES:
                            doc_has_struct_notes = True
                        elif at in VISUAL_TYPES:
                            doc_has_ink = True
                    if doc_has_ink:
                        break
            doc_detect_flattened = detect_flattened and not (doc_pages > 20 and doc_has_struct_notes and not doc_has_ink and clean_doc is None)

            for pno in range(doc_pages):
                page = doc[pno]
                page_num = pno + 1
                page_key = f"{doc_id}:p{page_num}"
                page_text = _norm_ws(page.get_text("text"))
                if not redacted:
                    page_texts_index[page_key] = page_text

                words = page.get_text("words")
                blocks = page.get_text("blocks", sort=True)
                visual_rects: list[tuple[fitz.Rect, str, str, str]] = []

                annots = list(page.annots() or [])
                for a_idx, annot in enumerate(annots):
                    atype = annot.type[1] if annot.type and len(annot.type) > 1 else "Unknown"
                    info = annot.info or {}
                    comment = str(info.get("content") or "").strip()
                    author = str(info.get("title") or "").strip()
                    mod_date = str(info.get("modDate") or "").strip()
                    colors = annot.colors or {}
                    rgb = colors.get("stroke") or colors.get("fill")
                    color_name = classify_color(rgb)
                    rect = fitz.Rect(annot.rect) & page.rect
                    if rect.is_empty:
                        continue

                    if atype in MARKUP_TYPES:
                        quad_rects = _extract_quad_rects(annot, page.rect)
                        exact_span = _extract_words_in_rects(words, quad_rects)
                        if not exact_span:
                            exact_span = _extract_words_in_rects(words, [rect])
                        ctx_win = _surrounding_context(blocks, rect)
                        if redacted:
                            exact_span = exact_span[:160]
                            ctx_win = ctx_win[:240]
                        structured_annotations.append({
                            "annot_id": f"{page_key}:a{a_idx}",
                            "doc_id": doc_id,
                            "doc_label": doc_label,
                            "page": page_num,
                            "channel": "structured_markup",
                            "annot_type": atype,
                            "color": color_name,
                            "polarity_hint": infer_polarity_hint(atype, color_name, comment),
                            "comment": comment,
                            "exact_span": exact_span,
                            "context_window": ctx_win,
                            "author": "" if redacted else author,
                            "mod_date": mod_date,
                        })
                        doc_struct_count += 1
                    elif atype in NOTE_TYPES:
                        ctx_win = _surrounding_context(blocks, rect)
                        if redacted:
                            ctx_win = ctx_win[:240]
                        structured_annotations.append({
                            "annot_id": f"{page_key}:a{a_idx}",
                            "doc_id": doc_id,
                            "doc_label": doc_label,
                            "page": page_num,
                            "channel": "structured_note",
                            "annot_type": atype,
                            "color": color_name,
                            "polarity_hint": infer_polarity_hint(atype, color_name, comment),
                            "comment": comment,
                            "exact_span": "",
                            "context_window": ctx_win,
                            "author": "" if redacted else author,
                            "mod_date": mod_date,
                        })
                        doc_struct_count += 1
                    elif atype in VISUAL_TYPES:
                        visual_rects.append((rect, atype, color_name, comment))

                # Group vector visual annotations on this page into merged crops
                if visual_rects and doc_crop_count < max_crops_per_doc:
                    merged = _merge_rects([item[0] for item in visual_rects], dilate=28.0)
                    for c_idx, cluster in enumerate(merged):
                        if doc_crop_count >= max_crops_per_doc:
                            break
                        clip = _expand_crop_rect(cluster, page.rect)
                        crop_id = f"{page_key}:ink{c_idx}"
                        crop_path = crops_dir / f"{doc_id}_p{page_num}_ink{c_idx}.png"
                        pw, ph = _render_crop_png(page, clip, crop_path, dpi=crop_dpi)
                        nearby = _surrounding_context(blocks, clip, max_chars=1400)
                        matching_comments = [
                            item[3]
                            for item in visual_rects
                            if item[3] and item[0].intersects(clip)
                        ]
                        visual_crops.append({
                            "crop_id": crop_id,
                            "doc_id": doc_id,
                            "doc_label": doc_label,
                            "page": page_num,
                            "channel": "vector_ink",
                            "image_path": str(crop_path),
                            "width": pw,
                            "height": ph,
                            "bbox": [round(cluster.x0, 1), round(cluster.y0, 1), round(cluster.x1, 1), round(cluster.y1, 1)],
                            "color_hints": sorted({item[2] for item in visual_rects if item[0].intersects(clip)}),
                            "attached_comments": matching_comments,
                            "nearby_text": nearby[:320] if redacted else nearby,
                        })
                        doc_crop_count += 1

                # Channel B: flattened colored ink detection when page had no vector crops
                if doc_detect_flattened and not visual_rects and doc_crop_count < max_crops_per_doc:
                    clean_page = clean_doc[pno] if (clean_doc is not None and pno < len(clean_doc)) else None
                    flat_clusters = _detect_flattened_clusters(
                        page,
                        clean_page=clean_page,
                        max_crops=max_flattened_crops_per_page,
                    )
                    for f_idx, cluster in enumerate(flat_clusters):
                        if doc_crop_count >= max_crops_per_doc:
                            break
                        clip = _expand_crop_rect(cluster, page.rect)
                        crop_id = f"{page_key}:flat{f_idx}"
                        crop_path = crops_dir / f"{doc_id}_p{page_num}_flat{f_idx}.png"
                        pw, ph = _render_crop_png(page, clip, crop_path, dpi=crop_dpi)
                        nearby = _surrounding_context(blocks, clip, max_chars=1400)
                        visual_crops.append({
                            "crop_id": crop_id,
                            "doc_id": doc_id,
                            "doc_label": doc_label,
                            "page": page_num,
                            "channel": "clean_diff" if clean_page is not None else "flattened_stroke",
                            "image_path": str(crop_path),
                            "width": pw,
                            "height": ph,
                            "bbox": [round(cluster.x0, 1), round(cluster.y0, 1), round(cluster.x1, 1), round(cluster.y1, 1)],
                            "color_hints": ["red"],
                            "attached_comments": [],
                            "nearby_text": nearby[:320] if redacted else nearby,
                        })
                        doc_crop_count += 1

            # Channel C: paired plaintext review file
            paired = _find_paired_review(pdf_file, explicit_rev if len(pdfs) == 1 else None)
            has_paired = paired is not None
            if paired:
                rev_path, rev_txt = paired
                # Collect page 1+ text snippet so proposals can verify excerpts
                p1_text = _norm_ws(doc[0].get_text("text")) if doc_pages > 0 else ""
                paired_reviews.append({
                    "review_id": f"{doc_id}:paired_review",
                    "doc_id": doc_id,
                    "doc_label": doc_label,
                    "source_file": "[REDACTED]" if redacted else rev_path,
                    "review_text": rev_txt[:8000],
                    "lead_excerpt_context": p1_text[:280] if redacted else p1_text[:2200],
                })

            documents.append({
                "doc_id": doc_id,
                "doc_label": doc_label,
                "source_file": "[REDACTED]" if redacted else str(pdf_file),
                "pages": doc_pages,
                "structured_count": doc_struct_count,
                "visual_crop_count": doc_crop_count,
                "has_paired_review": has_paired,
                "redacted": redacted,
            })
            doc.close()
    finally:
        if clean_doc is not None:
            clean_doc.close()

    bundle = {
        "schema_version": 1,
        "privacy_mode": privacy_mode,
        "redacted": redacted,
        "documents": documents,
        "structured_annotations": structured_annotations,
        "visual_crops": visual_crops,
        "paired_reviews": paired_reviews,
        "page_texts_index": page_texts_index,
        "stats": {
            "documents": len(documents),
            "structured_annotations": len(structured_annotations),
            "visual_crops": len(visual_crops),
            "paired_reviews": len(paired_reviews),
        },
    }
    (out_path / "extracted_bundle.json").write_text(
        json.dumps(bundle, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return bundle
