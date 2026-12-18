"""Deterministic pre-review visual & structural PDF audit (fonts, dup figures, chapter balance)."""

from __future__ import annotations

import hashlib
import io
import re
import statistics
from pathlib import Path
from typing import Any

import pymupdf as fitz
from PIL import Image

FRONT_BACK_RE = re.compile(
    r"^(?:[\d.]+\s*)?(?:abstract|declaration|acknowledg|list of\b|contents|table of contents|introduction|conclusion|conclusions|summary|supplementary|appendix|bibliography|references|摘要|目录|插图清单|附表清单|符号说明|缩略语|绪论|引言|结论|总结|总结与展望|参考文献|致谢|附录|攻读学位期间|声明|独创性声明)\b",
    re.IGNORECASE,
)
SUBPANEL_RE = re.compile(r"\(([A-Ha-h])\)")
FIG_LINE_RE = re.compile(r"(?:Figure|Fig\.|图)\s*\d+(?:\.\d+)?\s*[:.：]?", re.IGNORECASE)


def _dhash64(img_bytes: bytes) -> tuple[int, int] | None:
    """Compute 64-bit difference hash + dynamic range using tobytes() (no deprecated APIs)."""
    try:
        prev_max = Image.MAX_IMAGE_PIXELS
        Image.MAX_IMAGE_PIXELS = 80_000_000
        try:
            with Image.open(io.BytesIO(img_bytes)) as im:
                gray = im.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
                px = gray.tobytes()
        finally:
            Image.MAX_IMAGE_PIXELS = prev_max
    except Exception:
        return None
    contrast = max(px) - min(px)
    bits = 0
    bit_idx = 0
    for row in range(8):
        base = row * 9
        for col in range(8):
            if px[base + col] > px[base + col + 1]:
                bits |= 1 << bit_idx
            bit_idx += 1
    return bits, contrast


def _hamming(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def _page_chapter_map(toc: list[list[Any]], num_pages: int) -> dict[int, str]:
    l1 = [(max(1, int(item[2])), str(item[1]).strip()) for item in toc if len(item) >= 3 and item[0] == 1]
    out: dict[int, str] = {}
    if not l1:
        return out
    l1.sort(key=lambda x: x[0])
    for i, (start_p, title) in enumerate(l1):
        end_p = l1[i + 1][0] - 1 if i + 1 < len(l1) else num_pages
        for p in range(start_p, max(start_p, end_p) + 1):
            out[p] = title
    return out


def audit_pdf(
    pdf_path: str | Path,
    *,
    min_vector_font_pt: float = 7.2,
    near_dup_hamming: int = 6,
    semantic_only: bool = False,
) -> dict[str, Any]:
    p = Path(pdf_path).expanduser().resolve()
    if not p.is_file():
        raise FileNotFoundError(f"PDF file not found: {p}")

    doc = fitz.open(str(p))
    if doc.needs_pass:
        unlocked = False
        try:
            unlocked = bool(doc.authenticate(""))
        except Exception:
            unlocked = False
        if not unlocked and doc.needs_pass:
            doc.close()
            raise ValueError(f"PDF is password-protected (open password required): {p}")
    try:
        num_pages = len(doc)
        toc = doc.get_toc() or []
        page_to_chap = _page_chapter_map(toc, num_pages)

        tiny_font_pages: list[dict[str, Any]] = []
        dense_figure_candidates: list[dict[str, Any]] = []
        unique_images: list[dict[str, Any]] = []
        xref_pages: dict[int, set[int]] = {}
        sha_count: dict[str, int] = {}

        for pno in range(num_pages):
            page = doc[pno]
            page_num = pno + 1
            chap = page_to_chap.get(page_num, "")

            # 1. Tiny vector font scan
            tdict = {} if semantic_only else page.get_text("dict")
            tiny_spans: list[tuple[float, str]] = []
            for block in tdict.get("blocks", []):
                for line in block.get("lines", []):
                    for span in line.get("spans", []):
                        txt = str(span.get("text") or "").strip()
                        sz = float(span.get("size") or 0.0)
                        if len(txt) >= 2 and 0.5 < sz < min_vector_font_pt:
                            tiny_spans.append((sz, txt[:40]))
            if len(tiny_spans) >= 2:
                tiny_spans.sort(key=lambda x: x[0])
                tiny_font_pages.append({
                    "page": page_num,
                    "chapter": chap,
                    "min_size_pt": round(tiny_spans[0][0], 2),
                    "tiny_span_count": len(tiny_spans),
                    "sample_labels": [s[1] for s in tiny_spans[:5]],
                })

            # 2 & 4. Image hashes + effective DPI scan
            max_eff_dpi = 0.0
            for info in page.get_images(full=True) or []:
                xref = int(info[0])
                pw, ph = int(info[2]), int(info[3])
                if pw < 80 or ph < 80 or (pw * ph) > 40_000_000:
                    continue
                xref_pages.setdefault(xref, set()).add(page_num)
                try:
                    rects = [] if semantic_only else (page.get_image_rects(xref) or [])
                    for r in rects:
                        if r.width > 40:
                            eff_dpi = pw / (r.width / 72.0)
                            if eff_dpi > max_eff_dpi:
                                max_eff_dpi = eff_dpi
                except Exception:
                    pass

                # Extract once per (page, xref)
                if not any(u["xref"] == xref and u["page"] == page_num for u in unique_images):
                    try:
                        raw = doc.extract_image(xref)["image"]
                    except Exception:
                        continue
                    sha = hashlib.sha256(raw).hexdigest()[:16]
                    dh = _dhash64(raw)
                    if dh is None or dh[1] < 12:
                        continue
                    sha_count[sha] = sha_count.get(sha, 0) + 1
                    unique_images.append({
                        "page": page_num,
                        "chapter": chap,
                        "xref": xref,
                        "width": pw,
                        "height": ph,
                        "sha": sha,
                        "dhash": dh[0],
                    })

            # 4. Multi-panel figure caption heuristic
            if semantic_only:
                continue
            page_text = page.get_text("text") or ""
            panel_tags: set[str] = set()
            has_fig_caption = bool(FIG_LINE_RE.search(page_text))
            if has_fig_caption:
                for line in page_text.splitlines():
                    if FIG_LINE_RE.search(line) or len(panel_tags) > 0:
                        for m in SUBPANEL_RE.finditer(line):
                            panel_tags.add(m.group(1).upper())
            if len(panel_tags) >= 4 or max_eff_dpi >= 450.0:
                reasons = []
                if len(panel_tags) >= 4:
                    reasons.append(f"multi_panel_caption({','.join(sorted(panel_tags))})")
                if max_eff_dpi >= 450.0:
                    reasons.append(f"high_density_raster({round(max_eff_dpi)}dpi)")
                dense_figure_candidates.append({
                    "page": page_num,
                    "chapter": chap,
                    "reasons": reasons,
                })

        # Cross-page exact & near-duplicate figure detection (ignore recurring headers/logos > 4 pages)
        filtered_imgs = [im for im in unique_images if sha_count.get(im["sha"], 0) <= 4]
        duplicate_figures: list[dict[str, Any]] = []
        seen_pairs: set[tuple[int, int, str]] = set()
        for i in range(len(filtered_imgs)):
            a = filtered_imgs[i]
            for j in range(i + 1, len(filtered_imgs)):
                b = filtered_imgs[j]
                if a["page"] == b["page"]:
                    continue
                if a["sha"] == b["sha"]:
                    dist = 0
                    mtype = "exact"
                else:
                    dist = _hamming(a["dhash"], b["dhash"])
                    if dist > near_dup_hamming:
                        continue
                    mtype = "near_duplicate"
                pair_key = (min(a["page"], b["page"]), max(a["page"], b["page"]), mtype)
                if pair_key in seen_pairs:
                    continue
                seen_pairs.add(pair_key)
                duplicate_figures.append({
                    "page_a": a["page"],
                    "chapter_a": a["chapter"],
                    "page_b": b["page"],
                    "chapter_b": b["chapter"],
                    "match_type": mtype,
                    "hamming_distance": dist,
                    "size": f"{a['width']}x{a['height']}",
                })

        # 3. Chapter length balance & subsection ordering from TOC
        l1_entries = [(i, max(1, int(item[2])), str(item[1]).strip()) for i, item in enumerate(toc) if len(item) >= 3 and item[0] == 1]
        chapters: list[dict[str, Any]] = []
        for idx, (toc_i, start_p, title) in enumerate(l1_entries):
            end_p = l1_entries[idx + 1][1] - 1 if idx + 1 < len(l1_entries) else num_pages
            sub_end_toc = l1_entries[idx + 1][0] if idx + 1 < len(l1_entries) else len(toc)
            subs = [str(toc[k][1]).strip() for k in range(toc_i + 1, sub_end_toc) if len(toc[k]) >= 2 and toc[k][0] == 2]
            is_main = not bool(FRONT_BACK_RE.match(title))
            chapters.append({
                "title": title,
                "start_page": start_p,
                "end_page": max(start_p, end_p),
                "page_count": max(1, end_p - start_p + 1),
                "is_main_chapter": is_main,
                "subsections": subs,
            })

        main_chaps = [c for c in chapters if c["is_main_chapter"]]
        median_pages = float(statistics.median([c["page_count"] for c in main_chaps])) if main_chaps else 0.0
        thin_chapters = [
            c for c in main_chaps
            if len(main_chaps) >= 3 and c["page_count"] < 0.55 * median_pages
        ]

        summary_bullets: list[str] = []
        if tiny_font_pages:
            pages_str = ", ".join(f"p{x['page']}({x['min_size_pt']}pt)" for x in tiny_font_pages[:8])
            summary_bullets.append(f"Detected {len(tiny_font_pages)} page(s) with tiny vector labels (<{min_vector_font_pt}pt): {pages_str}.")
        if duplicate_figures:
            dup_str = ", ".join(f"p{d['page_a']}<->p{d['page_b']}({d['match_type']})" for d in duplicate_figures[:6])
            summary_bullets.append(f"Detected {len(duplicate_figures)} cross-page exact/near-duplicate figure pair(s): {dup_str}.")
        if thin_chapters:
            thin_str = ", ".join(f"{c['title']} ({c['page_count']}pp vs median {median_pages:.1f}pp)" for c in thin_chapters)
            summary_bullets.append(f"Detected {len(thin_chapters)} disproportionately brief main chapter(s): {thin_str}.")
        if dense_figure_candidates:
            summary_bullets.append(f"Found {len(dense_figure_candidates)} dense multi-panel or high-DPI raster figure page(s) suitable for visual legibility/decomposition check.")

        return {
            "ok": True,
            "file": str(p),
            "pages": num_pages,
            "tiny_font_pages": tiny_font_pages,
            "duplicate_figures": duplicate_figures,
            "chapter_balance": {
                "main_chapter_count": len(main_chaps),
                "median_pages": round(median_pages, 1),
                "thin_chapters": thin_chapters,
                "main_chapters": main_chaps,
            },
            "dense_figure_candidates": dense_figure_candidates,
            "summary_bullets": summary_bullets,
        }
    finally:
        doc.close()
