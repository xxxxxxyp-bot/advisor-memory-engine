"""CLI entrypoint for advisor-pdf-ingest."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .delta_synthesizer import (
    load_memory_state,
    render_ingest_report,
    submit_proposals_via_engine,
    synthesize_delta_proposals,
)
from .figure_audit import audit_pdf
from .parser import extract_annotations_bundle
from .vlm_vision import analyze_crops


def cmd_audit(args: argparse.Namespace) -> int:
    report = audit_pdf(
        args.pdf_path,
        min_vector_font_pt=args.min_font_pt,
        near_dup_hamming=args.near_dup_hamming,
        semantic_only=args.semantic_only,
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


def cmd_extract(args: argparse.Namespace) -> int:
    bundle = extract_annotations_bundle(
        args.input_path,
        args.out,
        detect_flattened=args.detect_flattened,
        privacy_mode=args.privacy_mode,
        clean_pdf_path=args.clean_pdf,
        review_text_path=args.review_text,
        max_flattened_crops_per_page=args.max_flattened_per_page,
        max_crops_per_doc=args.max_crops_per_doc,
        crop_dpi=args.crop_dpi,
    )
    print(json.dumps({
        "ok": True,
        "out_dir": str(Path(args.out).expanduser().resolve()),
        "stats": bundle["stats"],
        "privacy_mode": bundle["privacy_mode"],
    }, ensure_ascii=False, indent=2))
    return 0


def cmd_ingest(args: argparse.Namespace) -> int:
    out_dir = Path(args.out).expanduser().resolve()
    bundle = extract_annotations_bundle(
        args.input_path,
        out_dir,
        detect_flattened=args.detect_flattened,
        privacy_mode=args.privacy_mode,
        clean_pdf_path=args.clean_pdf,
        review_text_path=args.review_text,
        max_flattened_crops_per_page=args.max_flattened_per_page,
        max_crops_per_doc=args.max_crops_per_doc,
        crop_dpi=args.crop_dpi,
    )

    vlm_findings = analyze_crops(bundle, vlm_mode=args.vlm_mode)
    (out_dir / "vlm_findings.json").write_text(
        json.dumps(vlm_findings, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    memory_state = load_memory_state(args.memory_dir)
    proposals = synthesize_delta_proposals(
        bundle,
        vlm_findings,
        memory_state,
        synthesis_mode=args.synthesis_mode,
    )
    (out_dir / "proposals_draft.json").write_text(
        json.dumps(proposals, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    submit_res = None
    if args.apply_proposals and not args.dry_run and proposals:
        submit_res = submit_proposals_via_engine(
            args.memory_dir,
            proposals,
            engine_dir=args.engine_dir,
            source_tag=args.source_tag,
        )

    report_md = render_ingest_report(bundle, vlm_findings, proposals, submit_res)
    (out_dir / "ingest_report.md").write_text(report_md, encoding="utf-8")

    print(json.dumps({
        "ok": True,
        "out_dir": str(out_dir),
        "stats": bundle["stats"],
        "vlm_findings": len(vlm_findings),
        "proposals": len(proposals),
        "submit": submit_res,
        "dry_run": args.dry_run,
    }, ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="advisor-pdf-ingest", description="Mac Annotated-PDF Personal Profile Ingestor")
    sub = ap.add_subparsers(dest="command", required=True)

    def add_extract_flags(p: argparse.ArgumentParser) -> None:
        p.add_argument("input_path", help="PDF file or directory containing annotated PDFs")
        p.add_argument("--out", required=True, help="Output directory for crops, bundle JSON, and report")
        p.add_argument("--detect-flattened", action=argparse.BooleanOptionalAction, default=True)
        p.add_argument("--privacy-mode", choices=["standard", "redact_excerpts"], default="standard")
        p.add_argument("--clean-pdf", default=None, help="Optional clean un-annotated PDF for exact pixel diff")
        p.add_argument("--review-text", default=None, help="Optional explicit paired plaintext review file")
        p.add_argument("--max-flattened-per-page", type=int, default=3)
        p.add_argument("--max-crops-per-doc", type=int, default=30)
        p.add_argument("--crop-dpi", type=int, default=180)

    p_aud = sub.add_parser("audit", help="Run pre-review visual and structural PDF audit")
    p_aud.add_argument("pdf_path", help="PDF file path to audit")
    p_aud.add_argument("--min-font-pt", type=float, default=7.2)
    p_aud.add_argument("--semantic-only", action="store_true")
    p_aud.add_argument("--near-dup-hamming", type=int, default=6)
    p_aud.set_defaults(func=cmd_audit)

    p_ext = sub.add_parser("extract", help="Extract structured PDF annotations, visual crops, and paired reviews")
    add_extract_flags(p_ext)
    p_ext.set_defaults(func=cmd_extract)

    p_ing = sub.add_parser("ingest", help="Extract PDF annotations and synthesize Advisor-Memory-Engine proposals")
    add_extract_flags(p_ing)
    p_ing.add_argument("--memory-dir", required=True, help="Advisor-Memory-Engine data directory")
    p_ing.add_argument("--engine-dir", default=None, help="Optional path to advisor-memory-engine repo")
    p_ing.add_argument("--vlm-mode", choices=["openai", "none"], default="openai")
    p_ing.add_argument("--synthesis-mode", choices=["openai", "heuristic"], default="openai")
    p_ing.add_argument("--apply-proposals", action="store_true", help="Write pending proposals into memory-dir via engine")
    p_ing.add_argument("--dry-run", action="store_true", help="Synthesize proposals without writing into memory-dir")
    p_ing.add_argument("--source-tag", default="pdf_ingest:cli")
    p_ing.set_defaults(func=cmd_ingest)

    return ap


def main(argv: list[str] | None = None) -> int:
    ap = build_parser()
    args = ap.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
