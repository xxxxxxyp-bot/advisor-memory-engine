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
            doc = fitz.open(str(pdf_path))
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
    clean = re.sub(r"\s+", " ", str(excerpt or "")).strip()
    if len(clean) < 4:
        return []
    candidates = [clean[:140]]
    for part in re.split(r"(?<=[.!?。；])\s+", clean):
        part = part.strip()
        if len(part) >= 12:
            candidates.append(part[:120])
            break
    if len(clean) > 48:
        candidates.append(clean[:64])

    for query in candidates:
        hits = page.search_for(query)
        if hits:
            best = min(
                hits,
                key=lambda r: ((r.x0 + r.x1) / 2 - px) ** 2 + ((r.y0 + r.y1) / 2 - py) ** 2,
            )
            return [best]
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
    doc = _build_demo_pdf(payload) if src_pdf == "--blank" else fitz.open(src_pdf)
    author = str(payload.get("author") or "Advisor")
    placed_on_page = {}

    for item in payload.get("annotations") or []:
        pno = int(item.get("page") or 0) - 1
        text = str(item.get("text") or "").strip()
        if pno < 0 or pno >= len(doc) or not text:
            continue
        page = doc[pno]
        rect = page.rect
        nx = min(max(float(item.get("x", 0.9)), 0.04), 0.96)
        ny = min(max(float(item.get("y", 0.15)), 0.04), 0.96)
        px = rect.x0 + nx * rect.width
        py = rect.y0 + ny * rect.height

        # Avoid identical overlapping sticky-note icons on the same page
        seen_pts = placed_on_page.setdefault(pno, [])
        while any(abs(px - sx) < 14 and abs(py - sy) < 14 for sx, sy in seen_pts):
            py = min(rect.y1 - 24, py + 18)
        seen_pts.append((px, py))

        for hit in _pick_excerpt_quads(page, item.get("excerpt"), px, py):
            hl = page.add_highlight_annot(hit)
            hl.set_colors(stroke=ADVISOR_HIGHLIGHT_COLOR)
            hl.set_info(title=author, subject="Review Comment", content=text)
            hl.update()

        note = page.add_text_annot(fitz.Point(px, py), text, icon="Comment")
        note.set_colors(stroke=ADVISOR_NOTE_COLOR)
        note.set_info(title=author, subject="Review Comment", content=text)
        note.update()

    doc.save(out_pdf, deflate=True)
    doc.close()


if len(sys.argv) >= 3 and sys.argv[1] == "--scan-history":
    max_n = int(sys.argv[3]) if len(sys.argv) > 3 else 80
    print(json.dumps(scan_history_dir(sys.argv[2], max_n), ensure_ascii=False))
elif len(sys.argv) >= 5 and sys.argv[1] == "--export":
    export_annotated_pdf(sys.argv[2], sys.argv[3], sys.argv[4])
elif len(sys.argv) > 2:
    doc = fitz.open(sys.argv[1])
    page = doc[int(sys.argv[2]) - 1]
    page.get_pixmap(dpi=int(sys.argv[3]), alpha=False).save(sys.argv[4])
else:
    doc = fitz.open(sys.argv[1])
    pages = []
    for page in doc:
        w, h = page.rect.width, page.rect.height
        blocks = []
        for b in page.get_text("blocks", sort=True):
            if b[6] != 0:
                continue
            rect = (fitz.Rect(b[:4]) * page.rotation_matrix) & page.rect
            if not rect.is_empty:
                blocks.append(dict(text=b[4].strip(), x=rect.x0/w, y=rect.y0/h,
                                   w=rect.width/w, h=rect.height/h))
        pages.append(dict(pageNumber=page.number+1, width=w, height=h,
                          title="", sections=[], textBlocks=blocks))
    print(json.dumps(dict(metadata=doc.metadata, pages=pages)))
