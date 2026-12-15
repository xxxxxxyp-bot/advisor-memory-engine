import json
import os
import re
import sys
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

try:
    import pymupdf as fitz
except ImportError:
    import fitz

ADVISOR_NOTE_COLOR = (0.94, 0.74, 0.10)
ADVISOR_HIGHLIGHT_COLOR = (1.0, 0.92, 0.42)
ANNOT_NAMES = {
    "Highlight", "Underline", "StrikeOut", "Squiggly",
    "Text", "FreeText", "Caret",
    "Ink", "Line", "Square", "Circle", "Polygon", "PolyLine", "Stamp",
}
SKIP_SCAN_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", "__MACOSX", ".pytest_cache"}
ANNOTATED_NAME_RE = re.compile(r"(annotated|reviewed|marked|comment|feedback|批注|审稿|修改)", re.IGNORECASE)
REVIEW_TEXT_RE = re.compile(r"(review|comment|feedback|审稿|意见|批注)", re.IGNORECASE)
PAIR_SUFFIXES = (".review.txt", ".review.md", "_review.txt", "_review.md")


def _open_pdf_checked(pdf_path):
    doc = fitz.open(str(pdf_path))
    if doc.needs_pass:
        unlocked = False
        try:
            unlocked = bool(doc.authenticate(""))
        except Exception:
            unlocked = False
        if not unlocked and doc.needs_pass:
            doc.close()
            raise ValueError("PDF is password-protected (open password required). Please unlock/decrypt it first.")
    if len(doc) == 0:
        doc.close()
        raise ValueError("PDF contains zero pages.")
    return doc


def _sort_blocks_reading_order(items, pr):
    """Order blocks cleanly for single-column or 2-column academic layouts."""
    if len(items) < 4 or pr.width <= 0:
        return items
    mid_x = pr.x0 + pr.width * 0.5
    left = [it for it in items if it[0].x1 <= pr.x0 + pr.width * 0.52]
    right = [it for it in items if it[0].x0 >= pr.x0 + pr.width * 0.48]
    if len(left) < 2 or len(right) < 2:
        return items
    col_top = min(min(it[0].y0 for it in left), min(it[0].y0 for it in right))
    col_items_set = {id(it) for it in left} | {id(it) for it in right}
    spanning_top = [it for it in items if id(it) not in col_items_set and it[0].y0 <= col_top + 4]
    spanning_rest = [it for it in items if id(it) not in col_items_set and it[0].y0 > col_top + 4]
    spanning_top.sort(key=lambda it: (it[0].y0, it[0].x0))
    left.sort(key=lambda it: (it[0].y0, it[0].x0))
    right.sort(key=lambda it: (it[0].y0, it[0].x0))
    spanning_rest.sort(key=lambda it: (it[0].y0, it[0].x0))
    # Keep wide header banner first; place mid-page spanning tables/figures between or after cols
    return spanning_top + left + right + spanning_rest


def _inspect_text_quality(doc, pages):
    total_chars = 0
    garbled_chars = 0
    image_pages = 0
    for page_idx, pg_obj in enumerate(pages):
        txt = "".join(b.get("text", "") for b in pg_obj.get("textBlocks", []))
        stripped = re.sub(r"\s+", "", txt)
        total_chars += len(stripped)
        for ch in stripped:
            code = ord(ch)
            if ch == "\ufffd" or 0xE000 <= code <= 0xF8FF or (code < 32):
                garbled_chars += 1
        try:
            if doc[page_idx].get_images(full=False):
                image_pages += 1
        except Exception:
            pass

    if len(doc) == 1 and total_chars < 600:
        first_txt = " ".join(b.get("text", "") for b in pages[0].get("textBlocks", [])).lower()
        emb_count = 0
        try:
            emb_count = doc.embfile_count()
        except Exception:
            emb_count = 0
        if ("please wait" in first_txt and ("adobe reader" in first_txt or "pdf viewer" in first_txt)) or emb_count > 0:
            return "portfolio_or_xfa", total_chars

    if total_chars < 60 and (image_pages > 0 or len(doc) >= 1):
        return "scanned_no_text", total_chars
    if total_chars >= 40 and (garbled_chars / max(1, total_chars)) > 0.25:
        return "garbled_cmap", total_chars
    return "ok", total_chars


def scan_history_dir(root_path, max_files=80):
    root = Path(root_path).expanduser().resolve()
    if not root.exists():
        raise FileNotFoundError(f"Path not found: {root}")
    pdf_files = []
    text_files = []
    if root.is_file():
        if root.suffix.lower() == ".pdf":
            pdf_files.append(root)
        elif root.suffix.lower() in (".md", ".txt"):
            text_files.append(root)
    else:
        for cur, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d not in SKIP_SCAN_DIRS)
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                fp = Path(cur) / fname
                suf = fp.suffix.lower()
                if suf == ".pdf":
                    pdf_files.append(fp)
                elif suf in (".md", ".txt"):
                    text_files.append(fp)
                if len(pdf_files) + len(text_files) >= int(max_files) * 2:
                    break

    pdf_files = pdf_files[:int(max_files)]
    pdf_stems = {p.with_suffix("") for p in pdf_files}
    annotated_pdfs = []
    unannotated_pdfs = []

    for pdf_path in pdf_files:
        annot_count = 0
        type_counts = {}
        page_count = 0
        try:
            doc = _open_pdf_checked(pdf_path)
            page_count = len(doc)
            for page in doc:
                for annot in page.annots() or []:
                    atype = annot.type[1] if annot.type and len(annot.type) > 1 else "Unknown"
                    if atype in ANNOT_NAMES:
                        annot_count += 1
                        type_counts[atype] = type_counts.get(atype, 0) + 1
            doc.close()
        except Exception as exc:
            unannotated_pdfs.append({"path": str(pdf_path), "name": pdf_path.name, "error": str(exc)})
            continue

        companion_review = None
        for suf in PAIR_SUFFIXES:
            cand = pdf_path.with_name(pdf_path.stem + suf)
            if cand.is_file():
                companion_review = str(cand)
                break
        name_cue = bool(ANNOTATED_NAME_RE.search(pdf_path.stem))
        recommended = annot_count > 0 or bool(companion_review) or name_cue
        entry = {
            "path": str(pdf_path),
            "name": pdf_path.name,
            "pageCount": page_count,
            "annotationCount": annot_count,
            "annotationTypes": type_counts,
            "companionReviewText": companion_review,
            "filenameCue": name_cue,
            "recommended": recommended,
        }
        if recommended:
            annotated_pdfs.append(entry)
        else:
            unannotated_pdfs.append(entry)

    annotated_pdfs.sort(key=lambda x: (-x["annotationCount"], -(1 if x["companionReviewText"] else 0), x["name"]))

    review_texts = []
    for txt_path in text_files[:int(max_files)]:
        paired_pdf = None
        for suf in PAIR_SUFFIXES:
            if txt_path.name.lower().endswith(suf):
                stem_cand = txt_path.with_name(txt_path.name[:-len(suf)])
                if stem_cand in pdf_stems:
                    paired_pdf = str(stem_cand.with_suffix(".pdf"))
                    break
        if paired_pdf or REVIEW_TEXT_RE.search(txt_path.stem):
            review_texts.append({
                "path": str(txt_path),
                "name": txt_path.name,
                "sizeBytes": txt_path.stat().st_size,
                "pairedPdf": paired_pdf,
            })

    return {
        "ok": True,
        "rootPath": str(root),
        "scannedCount": len(pdf_files) + len(text_files),
        "annotatedPdfs": annotated_pdfs,
        "unannotatedPdfs": unannotated_pdfs,
        "reviewTexts": review_texts,
        "recommendedPdfPaths": [x["path"] for x in annotated_pdfs],
        "recommendedReviewTexts": [x["path"] for x in review_texts if not x["pairedPdf"]],
    }


def _pick_excerpt_quads(page, excerpt, px, py):
    raw = str(excerpt or "").strip()
    if not raw:
        return []
    clean = re.sub(r"\s+", " ", raw)
    dehyph = re.sub(r"(\w)-[ \t]*\r?\n\s*(?=\w)", r"\1", raw)
    # search_for returns separate rectangles for lines, table cells and
    # subscripts. Keep a whole occurrence as a single annotation.
    candidates = [clean, re.sub(r"\s+", " ", dehyph)]
    candidates.extend(part.strip() for part in re.split(r"(?<=[.!?。；])\s+", candidates[-1]) if part.strip())
    text = re.sub(r"\s+", " ", page.get_text("text", flags=fitz.TEXTFLAGS_SEARCH))
    for query in dict.fromkeys(candidates):
        hits = page.search_for(query)
        searchable = text
        if not hits and query.endswith("-"):
            # Some PDFs expose each printed line as its own block. Searching
            # with dehyphenation loses a genuine trailing hyphen in the quote.
            flags = fitz.TEXTFLAGS_SEARCH & ~fitz.TEXT_DEHYPHENATE
            hits = page.search_for(query, flags=flags)
            if hits:
                searchable = re.sub(r"\s+", " ", page.get_text("text", flags=flags))
        if not hits:
            continue
        count = searchable.casefold().count(query.casefold())
        if count == 1 or len(hits) == 1:
            return hits
        # If the same phrase occurs in multiple columns, select the one
        # nearest the pin. Avoid painting intervening unrelated occurrences.
        def distance(r):
            return (r.x1 - px) ** 2 + (r.y0 - py) ** 2
        if count > 1 and len(hits) % count == 0:
            size = len(hits) // count
            groups = [hits[i:i+size] for i in range(0, len(hits), size)]
            return min(groups, key=lambda g: min(map(distance, g)))
        return [min(hits, key=distance)]
    return []


def _build_demo_pdf(payload):
    doc = fitz.open()
    pages = payload.get("pages") or [{"pageNumber": 1, "width": 612, "height": 792, "title": payload.get("title") or "Manuscript", "sections": [], "textBlocks": []}]
    title = str(payload.get("title") or "Manuscript").replace("–", "-").replace("—", "-")
    author = str(payload.get("firstAuthor") or "Author").replace("–", "-").replace("—", "-")
    for idx, pg in enumerate(pages):
        w = float(pg.get("width") or 612)
        h = float(pg.get("height") or 792)
        page = doc.new_page(width=w, height=h)
        if idx == 0:
            page.insert_textbox(fitz.Rect(54, 48, w - 54, 145), f"{title}\n{author}", fontsize=15, fontname="helv")
        else:
            sub = str(pg.get("title") or f"Page {idx + 1}").replace("–", "-").replace("—", "-")
            page.insert_textbox(fitz.Rect(54, 48, w - 54, 110), sub, fontsize=13, fontname="helv")
        blocks = pg.get("textBlocks") or []
        sections = pg.get("sections") or []
        for b_i, b in enumerate(blocks):
            txt = str(b.get("text") or "").replace("–", "-").replace("—", "-").strip()
            heading = str(sections[b_i].get("heading") or "").strip() if b_i < len(sections) else ""
            full_txt = f"{heading}\n{txt}".strip() if heading else txt
            if not full_txt:
                continue
            bx = float(b.get("x", 0.09)) * w
            by = float(b.get("y", 0.25)) * h
            bw = max(120.0, float(b.get("w", 0.82)) * w)
            bh = max(70.0, float(b.get("h", 0.16)) * h)
            page.insert_textbox(fitz.Rect(bx, by, min(w - 40, bx + bw), min(h - 40, by + bh)), full_txt, fontsize=10.5, fontname="helv")
    return doc


def export_annotated_pdf(src_pdf, spec_json, out_pdf):
    payload = json.loads(open(spec_json, encoding="utf-8").read())
    annotations = payload.get("annotations")
    if not isinstance(annotations, list) or not annotations:
        raise ValueError("No approved comments to export.")
    for item in annotations:
        if (not isinstance(item, dict) or
                (item.get("source"), item.get("status")) not in (("ai", "accepted"), ("manual", "saved")) or
                not isinstance(item.get("text"), str) or not item["text"].strip()):
            raise ValueError("Only mentor-approved comments may be written to PDF.")
    if src_pdf != "--blank" and (Path(src_pdf).resolve() == Path(out_pdf).resolve() or
                                (Path(out_pdf).exists() and os.path.samefile(src_pdf, out_pdf))):
        raise ValueError("Refusing to overwrite the original manuscript.")
    doc = _build_demo_pdf(payload) if src_pdf == "--blank" else _open_pdf_checked(src_pdf)
    author = str(payload.get("author") or "Advisor")
    placed_on_page = {}
    highlighted = set()

    for item in annotations:
        pno = int(item.get("page") or 0) - 1
        text = str(item.get("text") or "").strip()
        if pno < 0 or pno >= len(doc) or not text:
            raise ValueError("Invalid page or empty approved comment.")
        page = doc[pno]
        rect = page.rect
        nx = min(max(float(item.get("x", 0.9)), 0.04), 0.96)
        ny = min(max(float(item.get("y", 0.15)), 0.04), 0.96)
        px = rect.x0 + nx * rect.width
        py = rect.y0 + ny * rect.height

        # Avoid identical overlapping sticky-note icons on the same page
        seen_pts = placed_on_page.setdefault(pno, [])
        # Search both directions. Clamping a downward shift at the page
        # bottom could otherwise loop forever on coincident comments.
        original_y = py
        for step in range(len(seen_pts) + 1):
            positions = (original_y + 18 * step, original_y - 18 * step)
            free = next((y for y in positions if rect.y0 <= y <= rect.y1 - 20
                         and not any(abs(px - sx) < 17 and abs(y - sy) < 17 for sx, sy in seen_pts)), None)
            if free is not None:
                py = free
                break
        seen_pts.append((px, py))

        hits = _pick_excerpt_quads(page, item.get("excerpt"), px, original_y)
        key = (pno, tuple(tuple(r) for r in hits))
        if hits and key not in highlighted:
            highlighted.add(key)
            hl = page.add_highlight_annot(hits)
            hl.set_colors(stroke=ADVISOR_HIGHLIGHT_COLOR)
            hl.set_info(title=author, subject="Review Comment", content=text)
            hl.update()

        note = page.add_text_annot(fitz.Point(px, py), text, icon="Comment")
        note.set_colors(stroke=ADVISOR_NOTE_COLOR)
        note.set_info(title=author, subject="Review Comment", content=text)
        note.update()

    try:
        doc.save(out_pdf, deflate=True, garbage=3, encryption=fitz.PDF_ENCRYPT_NONE)
    except Exception:
        doc.save(out_pdf, deflate=True)
    doc.close()


if len(sys.argv) >= 3 and sys.argv[1] == "--scan-history":
    max_n = int(sys.argv[3]) if len(sys.argv) > 3 else 80
    print(json.dumps(scan_history_dir(sys.argv[2], max_n), ensure_ascii=False))
elif len(sys.argv) >= 5 and sys.argv[1] == "--export":
    export_annotated_pdf(sys.argv[2], sys.argv[3], sys.argv[4])
elif len(sys.argv) == 4 and sys.argv[1] == "--plot-regions":
    sys.dont_write_bytecode = True
    from plot_regions import extract_regions
    with _open_pdf_checked(sys.argv[2]) as doc:
        print(json.dumps(extract_regions(doc, sys.argv[3]), allow_nan=False))
elif len(sys.argv) == 3 and sys.argv[1] == "--page-layout":
    with _open_pdf_checked(sys.argv[2]) as doc:
        print(json.dumps({page.number + 1: page.get_text("text", sort=True) for page in doc}))
elif len(sys.argv) > 2:
    doc = _open_pdf_checked(sys.argv[1])
    page = doc[int(sys.argv[2]) - 1]
    req_dpi = int(sys.argv[3])
    max_dim = max(float(page.rect.width or 1.0), float(page.rect.height or 1.0), 1.0)
    eff_dpi = min(req_dpi, max(36, int(2400.0 * 72.0 / max_dim)))
    page.get_pixmap(dpi=eff_dpi, alpha=False).save(sys.argv[4])
    doc.close()
else:
    doc = _open_pdf_checked(sys.argv[1])
    pages = []
    for page in doc:
        pr = page.rect
        w = max(float(pr.width), 1.0)
        h = max(float(pr.height), 1.0)
        raw_items = []
        for b in page.get_text("blocks", sort=True):
            if b[6] != 0:
                continue
            txt = str(b[4] or "").strip()
            if not txt:
                continue
            rect = fitz.Rect(b[:4]) & pr
            if not rect.is_empty:
                raw_items.append((rect, txt))
        ordered_items = _sort_blocks_reading_order(raw_items, pr)
        blocks = []
        for rect, txt in ordered_items:
            nx = max(0.0, min(1.0, (rect.x0 - pr.x0) / w))
            ny = max(0.0, min(1.0, (rect.y0 - pr.y0) / h))
            nw = max(0.0, min(1.0 - nx, rect.width / w))
            nh = max(0.0, min(1.0 - ny, rect.height / h))
            blocks.append(dict(text=txt, x=nx, y=ny, w=nw, h=nh))
        pages.append(dict(pageNumber=page.number + 1, width=w, height=h,
                          title="", sections=[], textBlocks=blocks))
    text_quality, total_chars = _inspect_text_quality(doc, pages)
    meta = dict(doc.metadata or {})
    meta["textQuality"] = text_quality
    meta["totalChars"] = total_chars
    doc.close()
    print(json.dumps(dict(metadata=meta, pages=pages)))
