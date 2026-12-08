"""Visual crop VLM transcription & verification for handwritten/ink PDF annotations."""

from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ALLOWED_POLARITY = {"BLOCK", "PASS", "EXEMPTION", "QUESTION"}
ALLOWED_SEVERITY = {"MUST_BLOCK", "SHOULD_RAISE", "TIER2_RADAR", "NONE"}


def _norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def loose_parse_json(text: str | None) -> Any:
    """Parse JSON tolerating markdown code fences and surrounding prose."""
    if text is None:
        return None
    s = str(text).strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", s, re.IGNORECASE)
    if fence:
        s = fence.group(1).strip()

    candidates = [s]
    arr_s, arr_e = s.find("["), s.rfind("]")
    if arr_s >= 0 and arr_e > arr_s:
        candidates.append(s[arr_s : arr_e + 1])
    obj_s, obj_e = s.find("{"), s.rfind("}")
    if obj_s >= 0 and obj_e > obj_s:
        candidates.append(s[obj_s : obj_e + 1])

    for cand in candidates:
        for variant in (cand, re.sub(r",\s*([}\]])", r"\1", cand)):
            try:
                return json.loads(variant)
            except Exception:
                continue
    return None


def build_vlm_crop_prompt(crop: dict[str, Any]) -> str:
    return f"""You are inspecting a cropped region from an academic manuscript PDF annotated by an advisor (using macOS Preview / Apple Pencil / GoodNotes).
Determine whether this crop contains genuine human review markup (handwriting, red X, question marks, circles, underlines, margin notes) vs merely normal colored paper figures/tables.

Crop metadata:
- crop_id: {crop['crop_id']}
- channel: {crop.get('channel')}
- color_hints: {crop.get('color_hints')}
- attached_comments: {crop.get('attached_comments')}

Nearby extracted manuscript text from the same region:
{crop.get('nearby_text', '')}

Return ONLY valid JSON with these exact keys:
{{
  "crop_id": "{crop['crop_id']}",
  "is_annotation_not_figure": true or false,
  "markup_type": "handwritten_note | cross_mark | question_mark | highlight_circle | underline_arrow | figure_false_positive",
  "transcribed_note": "Exact transcription and meaning of the advisor's handwriting/marks",
  "target_manuscript_excerpt": "Copy VERBATIM the exact sentence/phrase from the nearby manuscript text that the advisor is pointing at (or empty string if none)",
  "polarity_hint": "BLOCK | PASS | EXEMPTION | QUESTION",
  "severity_hint": "MUST_BLOCK | SHOULD_RAISE | TIER2_RADAR | NONE",
  "confidence": 0.0 to 1.0
}}"""


def parse_vlm_crop_result(raw_text: str, crop: dict[str, Any], page_text: str = "") -> dict[str, Any] | None:
    parsed = loose_parse_json(raw_text)
    if not isinstance(parsed, dict):
        return None
    if parsed.get("is_annotation_not_figure") is False:
        return None

    excerpt = " ".join(str(parsed.get("target_manuscript_excerpt") or "").split())
    haystack = _norm_ws(page_text or crop.get("nearby_text") or "")
    verified = bool(excerpt and len(excerpt) >= 12 and _norm_ws(excerpt) in haystack)

    pol = str(parsed.get("polarity_hint") or "QUESTION").upper()
    if pol not in ALLOWED_POLARITY:
        pol = "QUESTION"
    sev = str(parsed.get("severity_hint") or "SHOULD_RAISE").upper()
    if sev not in ALLOWED_SEVERITY:
        sev = "SHOULD_RAISE"
    try:
        conf = max(0.0, min(1.0, float(parsed.get("confidence", 0.5))))
    except Exception:
        conf = 0.5

    return {
        "crop_id": crop["crop_id"],
        "doc_id": crop["doc_id"],
        "doc_label": crop.get("doc_label", ""),
        "page": crop.get("page", 1),
        "is_annotation_not_figure": True,
        "markup_type": str(parsed.get("markup_type") or "handwritten_note"),
        "transcribed_note": str(parsed.get("transcribed_note") or "").strip(),
        "target_manuscript_excerpt": excerpt,
        "excerpt_verified": verified,
        "polarity_hint": pol,
        "severity_hint": sev,
        "confidence": round(conf, 3),
        "image_path": crop.get("image_path", ""),
    }


def _openai_vision_chat(base_url: str, api_key: str, model: str, prompt: str, image_path: Path, timeout_sec: int = 90) -> str:
    img_b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "temperature": 0.1,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{img_b64}"}},
                ],
            }
        ],
    }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"VLM HTTP {err.code}: {detail}") from err
    choices = body.get("choices") or []
    if not choices:
        raise RuntimeError("VLM response contained no choices")
    return str((choices[0].get("message") or {}).get("content") or "")


def analyze_crops(
    bundle: dict[str, Any],
    *,
    vlm_mode: str = "openai",
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout_sec: int = 90,
) -> list[dict[str, Any]]:
    crops = bundle.get("visual_crops") or []
    if not crops or vlm_mode == "none":
        return []

    resolved_url = (base_url or os.environ.get("ADVISOR_VLM_BASE_URL") or "").strip()
    resolved_key = (api_key or os.environ.get("ADVISOR_VLM_API_KEY") or "").strip()
    resolved_model = (model or os.environ.get("ADVISOR_VLM_MODEL") or "qwen2.5vl:7b").strip()
    if not resolved_url:
        raise ValueError("ADVISOR_VLM_BASE_URL is required when vlm_mode='openai' and visual crops exist")

    page_index = bundle.get("page_texts_index") or {}
    findings: list[dict[str, Any]] = []
    for crop in crops:
        img_p = Path(crop["image_path"])
        if not img_p.is_file():
            continue
        prompt = build_vlm_crop_prompt(crop)
        raw = _openai_vision_chat(resolved_url, resolved_key, resolved_model, prompt, img_p, timeout_sec=timeout_sec)
        page_key = f"{crop['doc_id']}:p{crop['page']}"
        parsed = parse_vlm_crop_result(raw, crop, page_index.get(page_key, crop.get("nearby_text", "")))
        if parsed and parsed.get("transcribed_note"):
            findings.append(parsed)
    return findings
