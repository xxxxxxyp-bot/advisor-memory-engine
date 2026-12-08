"""Delta preference synthesis from advisor PDF annotations -> Advisor-Memory-Engine proposals."""

from __future__ import annotations

import json
import os
import re
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .vlm_vision import loose_parse_json

ALLOWED_SEVERITY = {"MUST_BLOCK", "SHOULD_RAISE", "TIER2_RADAR", "IGNORE"}
STRONG_FATAL_RE = re.compile(
    r"(fatal|must[_\s-]?block|must reject|hard stop|unacceptable|invalidates|硬伤|致命|必须拒|不可接受|红线|一票否决|底线)",
    re.IGNORECASE,
)
TYPO_ONLY_RE = re.compile(
    r"(typo|typos|spelling|grammar|punctuation|whitespace|formatting|错别字|拼写|标点|排版|字体)",
    re.IGNORECASE,
)
METHODOLOGY_RE = re.compile(
    r"(baseline|ablation|hardware|sensor|sim2real|latency|ground truth|statistical|proof|leakage|eval|metric|experiment|基线|消融|真机|硬件|传感|延迟|实验|统计|指标)",
    re.IGNORECASE,
)


def _norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def load_memory_state(memory_dir: str | Path | None) -> dict[str, list[dict[str, Any]]]:
    """Load active criteria, stances, and concepts from Advisor-Memory-Engine nodes.jsonl."""
    state: dict[str, list[dict[str, Any]]] = {"criteria": [], "stances": [], "concepts": []}
    if not memory_dir:
        return state
    nodes_path = Path(memory_dir).expanduser().resolve() / "nodes.jsonl"
    if not nodes_path.is_file():
        return state

    nodes: dict[str, dict[str, Any]] = {}
    with nodes_path.open("r", encoding="utf-8", newline="\n") as fh:
        for line in fh:
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except Exception:
                continue
            nid = row.get("id")
            if not nid:
                continue
            if row.get("_deleted"):
                nodes.pop(nid, None)
            else:
                nodes[nid] = row

    for n in nodes.values():
        nt = n.get("nodeType")
        if nt == "criterion" and (n.get("status") in (None, "active")):
            state["criteria"].append({
                "id": n["id"],
                "content": n.get("content", ""),
                "severity": n.get("severity", "SHOULD_RAISE"),
                "triggerCondition": n.get("triggerCondition", ""),
                "passCondition": n.get("passCondition", ""),
            })
        elif nt == "stance" and (n.get("status") in (None, "active")):
            state["stances"].append({"id": n["id"], "content": n.get("content", "")})
        elif nt == "concept" and (n.get("status") in (None, "active")):
            state["concepts"].append({"id": n["id"], "content": n.get("content", "")})
    return state


def _collect_searchable_corpus(bundle: dict[str, Any]) -> list[str]:
    texts: list[str] = []
    for txt in (bundle.get("page_texts_index") or {}).values():
        if txt:
            texts.append(_norm_ws(txt))
    for ann in bundle.get("structured_annotations") or []:
        for k in ("exact_span", "context_window"):
            if ann.get(k):
                texts.append(_norm_ws(ann[k]))
    for crop in bundle.get("visual_crops") or []:
        if crop.get("nearby_text"):
            texts.append(_norm_ws(crop["nearby_text"]))
    for pr in bundle.get("paired_reviews") or []:
        if pr.get("lead_excerpt_context"):
            texts.append(_norm_ws(pr["lead_excerpt_context"]))
    return texts


def _collect_signals(bundle: dict[str, Any], vlm_findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    signals: list[dict[str, Any]] = []
    for ann in bundle.get("structured_annotations") or []:
        comment = str(ann.get("comment") or "").strip()
        excerpt = str(ann.get("exact_span") or ann.get("context_window") or "").strip()
        if not comment and ann.get("annot_type") != "StrikeOut":
            continue
        if not comment:
            comment = f"Marked {ann.get('annot_type')} ({ann.get('color')})"
        if not excerpt:
            excerpt = f"[Annotation at {ann.get('annot_id')}]"
        signals.append({
            "doc_id": ann["doc_id"],
            "doc_label": ann.get("doc_label", ""),
            "page": ann.get("page", 1),
            "source_id": ann["annot_id"],
            "channel": ann.get("channel", "structured"),
            "color": ann.get("color", "unknown"),
            "polarity_hint": ann.get("polarity_hint", "QUESTION"),
            "comment": comment,
            "excerpt": excerpt[:600],
        })

    for vf in vlm_findings or []:
        note = str(vf.get("transcribed_note") or "").strip()
        if not note:
            continue
        excerpt = str(vf.get("target_manuscript_excerpt") or "").strip() or f"[Visual crop {vf.get('crop_id')}]"
        signals.append({
            "doc_id": vf["doc_id"],
            "doc_label": vf.get("doc_label", ""),
            "page": vf.get("page", 1),
            "source_id": vf["crop_id"],
            "channel": "visual_vlm",
            "color": vf.get("markup_type", "handwritten_note"),
            "polarity_hint": vf.get("polarity_hint", "QUESTION"),
            "severity_hint": vf.get("severity_hint", "SHOULD_RAISE"),
            "comment": note,
            "excerpt": excerpt[:600],
        })

    for pr in bundle.get("paired_reviews") or []:
        rev_text = str(pr.get("review_text") or "").strip()
        if not rev_text:
            continue
        excerpt = str(pr.get("lead_excerpt_context") or "").strip() or f"[Paired review {pr.get('review_id')}]"
        low = rev_text.lower()
        pol = "BLOCK" if any(k in low for k in ("reject", "weakness", "missing", "flaw", "硬伤", "缺", "拒绝")) else "QUESTION"
        signals.append({
            "doc_id": pr["doc_id"],
            "doc_label": pr.get("doc_label", ""),
            "page": 1,
            "source_id": pr["review_id"],
            "channel": "paired_review",
            "color": "text",
            "polarity_hint": pol,
            "comment": rev_text[:1500],
            "excerpt": excerpt[:600],
        })
    return signals


def build_delta_prompt(
    bundle: dict[str, Any],
    vlm_findings: list[dict[str, Any]],
    memory_state: dict[str, list[dict[str, Any]]],
) -> str:
    signals = _collect_signals(bundle, vlm_findings)
    return f"""You are building an academic advisor's personalized reviewing preference delta from their historical annotated PDFs and paired reviews.
Synthesize concrete, generalizable reviewing preferences into Advisor-Memory-Engine Evolution Proposals by comparing the advisor's signals against the active pretrained/existing criteria.

<EXISTING_ACTIVE_MEMORY>
{json.dumps(memory_state, ensure_ascii=False, indent=2)}
</EXISTING_ACTIVE_MEMORY>

<ADVISOR_HISTORICAL_SIGNALS>
{json.dumps(signals, ensure_ascii=False, indent=2)}
</ADVISOR_HISTORICAL_SIGNALS>

STRICT RULES:
1. Prefer Delta refinement over duplication:
   - Use `action: "supersede"` with an exact `targetCriterionId` from `<EXISTING_ACTIVE_MEMORY>` when the advisor's markings escalate a rule to `MUST_BLOCK` or tighten/personalize it.
   - Use `action: "adopt"` with `targetCriterionId: null` ONLY for genuinely distinct personal standards not covered above.
   - Use `action: "exempt"` with `targetCriterionId` (if modifying an existing rule) or `null` when the advisor explicitly waives/accepts a concern (`verdict: "PASS"`, `exception: true`) or gives clear positive praise (`verdict: "PASS"`, `exception: false`).
2. `draftCriterion` MUST be declarative and model-agnostic (never mention LLMs/prompts). `severity` MUST be one of `MUST_BLOCK`, `SHOULD_RAISE`, `TIER2_RADAR`, `IGNORE`.
3. Anti-overfitting: NEVER emit `MUST_BLOCK` for isolated spelling/typo/formatting remarks or single-paper casual questions; reserve `MUST_BLOCK` for recurring/fatal methodological or physical rigor red-lines.
4. `evidenceEpisode`: include 1-4 episodes using verbatim `manuscriptExcerpt` from the signals and clear `reviewComment` preserving the advisor's personal critique.
5. `groundedIn`: reuse exact `{{"nodeType": "stance"|"concept", "content": "..."}}` from `<EXISTING_ACTIVE_MEMORY>` where applicable.

Return ONLY a JSON array of proposal objects:
[
  {{
    "action": "supersede | adopt | exempt",
    "targetCriterionId": "existing id or null",
    "draftCriterion": {{
      "content": "...",
      "severity": "MUST_BLOCK | SHOULD_RAISE | TIER2_RADAR | IGNORE",
      "triggerCondition": "...",
      "passCondition": "...",
      "groundedIn": [{{"nodeType": "stance", "content": "..."}}]
    }},
    "evidenceEpisode": [
      {{
        "manuscriptExcerpt": "...",
        "reviewComment": "...",
        "verdict": "BLOCK | PASS",
        "exception": false,
        "paperMeta": {{"doc_id": "...", "page": 1, "source_id": "..."}}
      }}
    ]
  }}
]"""


def validate_and_normalize_proposals(
    raw_or_list: Any,
    bundle: dict[str, Any],
    memory_state: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    parsed = loose_parse_json(raw_or_list) if isinstance(raw_or_list, str) else raw_or_list
    if isinstance(parsed, dict) and isinstance(parsed.get("proposals"), list):
        parsed = parsed["proposals"]
    if not isinstance(parsed, list):
        return []

    active_criteria = {c["id"]: c for c in (memory_state.get("criteria") or []) if c.get("id")}
    valid_stances = {s["content"] for s in (memory_state.get("stances") or []) if s.get("content")}
    valid_concepts = {c["content"] for c in (memory_state.get("concepts") or []) if c.get("content")}
    searchable = _collect_searchable_corpus(bundle)

    out: list[dict[str, Any]] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        draft = item.get("draftCriterion")
        if not isinstance(draft, dict):
            continue
        content = str(draft.get("content") or "").strip()
        if not content:
            continue

        action = str(item.get("action") or "adopt").strip().lower()
        if action not in ("adopt", "supersede", "exempt"):
            action = "adopt"

        target_id = item.get("targetCriterionId")
        if target_id is not None:
            target_id = str(target_id).strip() or None
        if target_id and target_id not in active_criteria:
            target_id = None
            if action == "supersede":
                action = "adopt"
        if action == "adopt":
            target_id = None

        severity = str(draft.get("severity") or "SHOULD_RAISE").strip().upper()
        if severity not in ALLOWED_SEVERITY:
            severity = "SHOULD_RAISE"

        raw_grounds = draft.get("groundedIn") or []
        grounds: list[dict[str, str]] = []
        for g in raw_grounds:
            if not isinstance(g, dict):
                continue
            gt = g.get("nodeType")
            gc = str(g.get("content") or "").strip()
            if gt == "stance" and gc in valid_stances:
                grounds.append({"nodeType": "stance", "content": gc})
            elif gt == "concept" and gc in valid_concepts:
                grounds.append({"nodeType": "concept", "content": gc})
        if not grounds and memory_state.get("stances"):
            first_stance = memory_state["stances"][0]["content"]
            if first_stance:
                grounds.append({"nodeType": "stance", "content": first_stance})

        raw_eps = item.get("evidenceEpisode") or []
        if isinstance(raw_eps, dict):
            raw_eps = [raw_eps]
        episodes: list[dict[str, Any]] = []
        doc_ids: set[str] = set()
        comments_joined = []
        for ep in raw_eps:
            if not isinstance(ep, dict):
                continue
            excerpt = str(ep.get("manuscriptExcerpt") or "").strip()
            comment = str(ep.get("reviewComment") or "").strip()
            if not excerpt or not comment:
                continue
            verdict = str(ep.get("verdict") or "BLOCK").strip().upper()
            if verdict == "LGTM":
                verdict = "PASS"
            if verdict not in ("BLOCK", "PASS"):
                verdict = "BLOCK"
            is_exc = verdict == "PASS" and bool(ep.get("exception"))
            pmeta = ep.get("paperMeta") if isinstance(ep.get("paperMeta"), dict) else {}
            if pmeta.get("doc_id"):
                doc_ids.add(str(pmeta["doc_id"]))
            comments_joined.append(comment)

            norm_ex = _norm_ws(excerpt)
            verified = bool(len(norm_ex) >= 12 and any(norm_ex in txt for txt in searchable))
            episodes.append({
                "manuscriptExcerpt": excerpt,
                "reviewComment": comment,
                "verdict": verdict,
                "exception": is_exc,
                "excerptVerified": verified,
                "paperMeta": pmeta,
            })

        if not episodes:
            continue

        # Anti-overfitting calibration guard
        combined_comments = " ".join(comments_joined) + " " + content
        is_typo_only = bool(TYPO_ONLY_RE.search(combined_comments) and not METHODOLOGY_RE.search(combined_comments))
        has_fatal_signal = bool(STRONG_FATAL_RE.search(combined_comments))
        if is_typo_only and severity in ("MUST_BLOCK", "SHOULD_RAISE"):
            severity = "TIER2_RADAR"
        elif severity == "MUST_BLOCK" and len(doc_ids) < 2 and action == "adopt" and not has_fatal_signal:
            severity = "SHOULD_RAISE"

        out.append({
            "action": action,
            "targetCriterionId": target_id,
            "draftCriterion": {
                "content": content,
                "severity": severity,
                "triggerCondition": str(draft.get("triggerCondition") or "").strip() or "Specified by advisor review history",
                "passCondition": str(draft.get("passCondition") or "").strip() or "Addresses the raised concern with concrete evidence",
                "groundedIn": grounds,
            },
            "evidenceEpisode": episodes,
        })
    return out


def _token_overlap(a: str, b: str) -> float:
    ta = {w for w in re.findall(r"[a-z0-9_]+|[\u4e00-\u9fff]{2,}", a.lower()) if len(w) >= 2}
    tb = {w for w in re.findall(r"[a-z0-9_]+|[\u4e00-\u9fff]{2,}", b.lower()) if len(w) >= 2}
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / float(min(len(ta), len(tb)))


def heuristic_synthesize(
    bundle: dict[str, Any],
    vlm_findings: list[dict[str, Any]],
    memory_state: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """Zero-cost deterministic synthesizer for offline testing or fallback."""
    signals = _collect_signals(bundle, vlm_findings)
    if not signals:
        return []

    criteria = memory_state.get("criteria") or []
    grouped: dict[str, list[dict[str, Any]]] = {}

    for sig in signals:
        best_cid = None
        best_score = 0.0
        sig_text = f"{sig['comment']} {sig['excerpt']}"
        for c in criteria:
            sc = _token_overlap(sig_text, f"{c.get('content', '')} {c.get('triggerCondition', '')}")
            if sc > best_score:
                best_score = sc
                best_cid = c["id"]
        key = f"target:{best_cid}" if (best_cid and best_score >= 0.2) else f"sig:{sig['source_id']}"
        grouped.setdefault(key, []).append(sig)

    proposals: list[dict[str, Any]] = []
    crit_map = {c["id"]: c for c in criteria}

    for key, sigs in grouped.items():
        comments = " ".join(s["comment"] for s in sigs)
        is_typo = bool(TYPO_ONLY_RE.search(comments) and not METHODOLOGY_RE.search(comments))
        has_fatal = bool(STRONG_FATAL_RE.search(comments))
        pols = [s["polarity_hint"] for s in sigs]
        distinct_docs = {s["doc_id"] for s in sigs}

        episodes = []
        for s in sigs[:4]:
            verdict = "PASS" if s["polarity_hint"] in ("PASS", "EXEMPTION") else "BLOCK"
            is_exc = s["polarity_hint"] == "EXEMPTION" or (verdict == "PASS" and any(w in s["comment"].lower() for w in ("exempt", "ignore", "acceptable", "豁免", "可接受")))
            episodes.append({
                "manuscriptExcerpt": s["excerpt"],
                "reviewComment": s["comment"],
                "verdict": verdict,
                "exception": is_exc,
                "paperMeta": {"doc_id": s["doc_id"], "page": s["page"], "source_id": s["source_id"]},
            })

        if key.startswith("target:"):
            cid = key.split(":", 1)[1]
            target = crit_map[cid]
            all_pass = all(p in ("PASS", "EXEMPTION") for p in pols)
            action = "exempt" if all_pass else "supersede"
            sev = target.get("severity", "SHOULD_RAISE")
            if not all_pass and (has_fatal or len(distinct_docs) >= 2):
                sev = "MUST_BLOCK"
            proposals.append({
                "action": action,
                "targetCriterionId": cid,
                "draftCriterion": {
                    "content": target["content"],
                    "severity": sev,
                    "triggerCondition": target.get("triggerCondition") or "Triggered by manuscript evidence",
                    "passCondition": target.get("passCondition") or "Resolved by concrete evidence or revision",
                    "groundedIn": [],
                },
                "evidenceEpisode": episodes,
            })
        else:
            s0 = sigs[0]
            if is_typo:
                sev = "TIER2_RADAR"
            elif has_fatal or len(distinct_docs) >= 2 or s0.get("severity_hint") == "MUST_BLOCK":
                sev = "MUST_BLOCK"
            elif s0["polarity_hint"] == "PASS":
                sev = "TIER2_RADAR"
            else:
                sev = "SHOULD_RAISE"
            proposals.append({
                "action": "adopt",
                "targetCriterionId": None,
                "draftCriterion": {
                    "content": s0["comment"][:160],
                    "severity": sev,
                    "triggerCondition": f"Detected in manuscript section matching advisor {s0['channel']} note",
                    "passCondition": "Addressed directly in experiments, analysis, or clear exposition",
                    "groundedIn": [],
                },
                "evidenceEpisode": episodes,
            })

    return validate_and_normalize_proposals(proposals, bundle, memory_state)


def _openai_chat_json(base_url: str, api_key: str, model: str, prompt: str, timeout_sec: int = 120) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "temperature": 0.2,
        "messages": [{"role": "user", "content": prompt}],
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
        raise RuntimeError(f"Delta LLM HTTP {err.code}: {detail}") from err
    choices = body.get("choices") or []
    if not choices:
        raise RuntimeError("Delta LLM returned no choices")
    return str((choices[0].get("message") or {}).get("content") or "")


def synthesize_delta_proposals(
    bundle: dict[str, Any],
    vlm_findings: list[dict[str, Any]],
    memory_state: dict[str, list[dict[str, Any]]],
    *,
    synthesis_mode: str = "openai",
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout_sec: int = 120,
) -> list[dict[str, Any]]:
    if synthesis_mode == "heuristic":
        return heuristic_synthesize(bundle, vlm_findings, memory_state)

    resolved_url = (base_url or os.environ.get("ADVISOR_LLM_BASE_URL") or os.environ.get("ADVISOR_VLM_BASE_URL") or "").strip()
    resolved_key = (api_key or os.environ.get("ADVISOR_LLM_API_KEY") or os.environ.get("ADVISOR_VLM_API_KEY") or "").strip()
    resolved_model = (model or os.environ.get("ADVISOR_LLM_MODEL") or os.environ.get("ADVISOR_VLM_MODEL") or "").strip()
    if not resolved_url or not resolved_model:
        raise ValueError("ADVISOR_LLM_BASE_URL and ADVISOR_LLM_MODEL are required when synthesis_mode='openai'")

    prompt = build_delta_prompt(bundle, vlm_findings, memory_state)
    raw = _openai_chat_json(resolved_url, resolved_key, resolved_model, prompt, timeout_sec=timeout_sec)
    return validate_and_normalize_proposals(raw, bundle, memory_state)


def resolve_engine_dir(explicit: str | Path | None = None) -> Path:
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if (p / "engine" / "src" / "engine.js").is_file():
            return p
    here = Path(__file__).resolve()
    candidates = [
        here.parents[2],
        here.parents[2] / "feiyuos-memory-graph",
        here.parents[3] / "feiyuos-memory-graph" if len(here.parents) > 3 else here.parents[2],
    ]
    for c in candidates:
        if (c / "engine" / "src" / "engine.js").is_file():
            return c
    raise FileNotFoundError("Could not locate advisor-memory-engine directory")


def submit_proposals_via_engine(
    memory_dir: str | Path,
    proposals: list[dict[str, Any]],
    *,
    engine_dir: str | Path | None = None,
    source_tag: str = "pdf_ingest:cli",
) -> dict[str, Any]:
    """Submit proposal drafts through Advisor-Memory-Engine's Store/review.js (never direct JSONL edits)."""
    if not proposals:
        return {"submitted": 0, "failed": 0, "proposals": []}

    eng_root = resolve_engine_dir(engine_dir)
    mem_path = Path(memory_dir).expanduser().resolve()
    mem_path.mkdir(parents=True, exist_ok=True)

    node_script = r"""
const fs = require('fs');
const path = require('path');
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const { MemoryEngine, providers } = require(path.join(payload.engineDir, 'engine/src/engine.js'));
const storage = require(path.join(payload.engineDir, 'engine/src/store.js'));

const store = storage.Store.open(payload.memoryDir);
const engine = new MemoryEngine({ store, provider: providers.offline(), retrieval: { recallAllActive: true } });

const submitted = [];
const errors = [];
for (const draft of payload.proposals) {
  try {
    const saved = engine.proposeEvolution({ ...draft, source: payload.sourceTag });
    submitted.push({ id: saved.id, action: saved.action, severity: saved.draftCriterion.severity, content: saved.draftCriterion.content });
  } catch (err) {
    errors.push({ error: String(err && err.message ? err.message : err), content: draft?.draftCriterion?.content || '' });
  }
}
engine.close().then(() => {
  process.stdout.write(JSON.stringify({ submitted: submitted.length, failed: errors.length, proposals: submitted, errors }));
}).catch(err => {
  process.stderr.write(String(err));
  process.exit(1);
});
"""
    inp = json.dumps({
        "engineDir": str(eng_root),
        "memoryDir": str(mem_path),
        "proposals": proposals,
        "sourceTag": source_tag,
    }, ensure_ascii=False)

    res = subprocess.run(
        ["node", "--input-type=commonjs", "-e", node_script],
        input=inp,
        text=True,
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Engine submission failed (rc={res.returncode}): {res.stderr or res.stdout}")
    return json.loads(res.stdout)


def render_ingest_report(
    bundle: dict[str, Any],
    vlm_findings: list[dict[str, Any]],
    proposals: list[dict[str, Any]],
    submit_res: dict[str, Any] | None = None,
) -> str:
    stats = bundle.get("stats") or {}
    lines = [
        "# Advisor PDF Annotation Ingest Report",
        "",
        f"- Privacy Mode: `{bundle.get('privacy_mode', 'standard')}`",
        f"- Documents Parsed: `{stats.get('documents', 0)}`",
        f"- Structured Annotations (Highlights / Notes / StrikeOuts): `{stats.get('structured_annotations', 0)}`",
        f"- Visual Crops Rendered (Ink / Flattened Strokes): `{stats.get('visual_crops', 0)}`",
        f"- Verified Visual Findings (VLM): `{len(vlm_findings)}`",
        f"- Paired Text Reviews: `{stats.get('paired_reviews', 0)}`",
        f"- Synthesized Proposals: `{len(proposals)}`",
    ]
    if submit_res is not None:
        lines.append(f"- Submitted to `proposals.jsonl` (pending review): `{submit_res.get('submitted', 0)}` (failed: `{submit_res.get('failed', 0)}`)")

    lines.extend(["", "## Synthesized Personal Rule Proposals", ""])
    if not proposals:
        lines.append("_(No proposals generated)_")
    for idx, p in enumerate(proposals, start=1):
        dc = p["draftCriterion"]
        eps = p.get("evidenceEpisode") or []
        target = p.get("targetCriterionId") or "new"
        lines.extend([
            f"### {idx}. [{p['action']}] ({dc['severity']}) {dc['content']}",
            f"- Target Criterion: `{target}`",
            f"- Trigger: {dc['triggerCondition']}",
            f"- Pass / Exemption: {dc['passCondition']}",
            f"- Evidence Episodes ({len(eps)}):",
        ])
        for ep in eps:
            flag = "verified" if ep.get("excerptVerified") else "unverified"
            lines.append(f"  - `{ep['verdict']}` (exc={ep.get('exception', False)}, {flag}): {ep['reviewComment'][:240]}")
            lines.append(f"    - Excerpt: `{ep['manuscriptExcerpt'][:200]}`")
        lines.append("")
    return "\n".join(lines)
