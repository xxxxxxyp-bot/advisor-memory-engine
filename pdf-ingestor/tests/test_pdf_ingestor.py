"""End-to-end tests for Mac Annotated-PDF Personal Profile Ingestor."""

from __future__ import annotations

import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import pymupdf as fitz
from PIL import Image, ImageDraw

from advisor_pdf_ingest.cli import main as cli_main
from advisor_pdf_ingest.delta_synthesizer import (
    heuristic_synthesize,
    load_memory_state,
    resolve_engine_dir,
    submit_proposals_via_engine,
    validate_and_normalize_proposals,
)
from advisor_pdf_ingest.figure_audit import audit_pdf
from advisor_pdf_ingest.parser import extract_annotations_bundle
from advisor_pdf_ingest.vlm_vision import parse_vlm_crop_result


def _create_sample_annotated_pdf(work_dir: Path) -> Path:
    pdf_path = work_dir / "tactile_paper.pdf"
    doc = fitz.open()
    doc.set_metadata({"title": "Tactile Policy Learning on Real Hardware"})

    # Page 1: Highlights, FreeText typo note, StrikeOut
    p1 = doc.new_page(width=595, height=842)
    s1 = "We evaluate our tactile gripper solely in simulation without hardware validation."
    s2 = "All training and test trajectories were collected on separate physical runs."
    s3 = "Section 2 presents the kinematics equations cleanly."
    s4 = "Baseline X was omitted due to compute constraints."
    p1.insert_text((72, 100), s1, fontsize=11)
    p1.insert_text((72, 140), s2, fontsize=11)
    p1.insert_text((72, 180), s3, fontsize=11)
    p1.insert_text((72, 220), s4, fontsize=11)

    r1 = p1.search_for("solely in simulation without hardware validation")[0]
    a1 = p1.add_highlight_annot(r1)
    a1.set_colors(stroke=(0.95, 0.1, 0.1))
    a1.set_info(content="Fatal flaw: hardware force calibration against independent physical reference is missing, must reject.")
    a1.update()

    r2 = p1.search_for("collected on separate physical runs")[0]
    a2 = p1.add_highlight_annot(r2)
    a2.set_colors(stroke=(0.1, 0.85, 0.2))
    a2.set_info(content="Clear data separation, well done PASS")
    a2.update()

    a3 = p1.add_freetext_annot(fitz.Rect(72, 192, 340, 212), "Typo in equation symbol subscript")
    a3.update()

    r4 = p1.search_for("Baseline X was omitted")[0]
    a4 = p1.add_strikeout_annot(r4)
    a4.set_colors(stroke=(0.9, 0.2, 0.1))
    a4.set_info(content="Missing baseline X comparison")
    a4.update()

    # Page 2: Two nearby Ink strokes + Text note (should merge into 1 crop)
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((72, 300), "Table 1: Real-robot grasping success rate (n=5 trials).", fontsize=11)
    ink = p2.add_ink_annot([[(68, 288), (260, 288), (260, 315)], [(70, 318), (265, 318)]])
    ink.set_colors(stroke=(0.95, 0.05, 0.05))
    ink.set_info(content="Circle around small sample table")
    ink.update()

    t_note = p2.add_text_annot((300, 295), "Sample size n=5 trials is too small without statistical variance")
    t_note.update()

    # Page 3: Flattened drawing (no annotation objects, simulates Apple Pencil / GoodNotes flattened ink)
    p3 = doc.new_page(width=595, height=842)
    p3.insert_text((72, 420), "Sim-to-real latency is 180ms on CPU during closed-loop control.", fontsize=11)
    p3.draw_line((65, 430), (380, 430), color=(0.95, 0.05, 0.05), width=3.5)
    p3.draw_circle((210, 420), 28, color=(0.95, 0.05, 0.05), width=3.0)

    doc.save(str(pdf_path))
    doc.close()

    # Sibling paired plaintext review (Channel C)
    (work_dir / "tactile_paper.review.txt").write_text(
        "Weakness: Real-robot closed-loop latency ablation is missing; hardware calibration vs ground truth is absent.",
        encoding="utf-8",
    )
    return pdf_path


def _seed_memory_dir(memory_dir: Path) -> None:
    eng = resolve_engine_dir()
    script = """
    const path = require('path');
    const storage = require(path.join(process.argv[1], 'engine/src/store.js'));
    const store = storage.Store.open(process.argv[2]);
    store.putNode({
      id: 'stance:0',
      nodeType: 'stance',
      content: 'Empirical physical grounding over simulation claims.',
      importance: 1.0,
      custom: true
    });
    store.putNode({
      id: 'criterion:hw_force',
      nodeType: 'criterion',
      content: 'Hardware force or contact accuracy is evaluated against an independent physical reference.',
      severity: 'SHOULD_RAISE',
      status: 'active',
      triggerCondition: 'Evaluated purely in simulation without hardware calibration or independent reference.',
      passCondition: 'Hardware reference measurements quantify contact or force error.'
    });
    """
    subprocess.run(
        ["node", "--input-type=commonjs", "-e", script, str(eng), str(memory_dir)],
        check=True,
    )


class PdfIngestorTests(unittest.TestCase):
    def test_dual_channel_extraction_and_privacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            pdf_path = _create_sample_annotated_pdf(tdir)
            out_std = tdir / "out_std"
            bundle = extract_annotations_bundle(pdf_path, out_std, detect_flattened=True, privacy_mode="standard")

            self.assertEqual(bundle["stats"]["documents"], 1)
            self.assertEqual(bundle["stats"]["structured_annotations"], 5)
            self.assertEqual(bundle["stats"]["paired_reviews"], 1)
            self.assertGreaterEqual(bundle["stats"]["visual_crops"], 2)

            # Channel A highlight verbatim span & semantic colors
            highlights = [a for a in bundle["structured_annotations"] if a["annot_type"] == "Highlight"]
            self.assertEqual(len(highlights), 2)
            red_hl = next(h for h in highlights if h["color"] == "red")
            green_hl = next(h for h in highlights if h["color"] == "green")
            self.assertIn("without hardware validation", red_hl["exact_span"])
            self.assertEqual(red_hl["polarity_hint"], "BLOCK")
            self.assertEqual(green_hl["polarity_hint"], "PASS")

            # Channel A merged Ink crop on page 2 + Channel B flattened stroke crop on page 3
            channels = {c["channel"] for c in bundle["visual_crops"]}
            self.assertIn("vector_ink", channels)
            self.assertIn("flattened_stroke", channels)
            p3_crop = next(c for c in bundle["visual_crops"] if c["channel"] == "flattened_stroke")
            self.assertEqual(p3_crop["page"], 3)
            self.assertIn("180ms", p3_crop["nearby_text"])
            with Image.open(p3_crop["image_path"]) as im:
                self.assertGreater(im.width, 100)
                self.assertGreater(im.height, 100)

            # Privacy redaction mode
            out_priv = tdir / "out_priv"
            priv_bundle = extract_annotations_bundle(pdf_path, out_priv, privacy_mode="redact_excerpts")
            self.assertTrue(priv_bundle["redacted"])
            self.assertEqual(priv_bundle["page_texts_index"], {})
            self.assertTrue(priv_bundle["documents"][0]["doc_label"].startswith("[REDACTED:doc_"))
            self.assertEqual(priv_bundle["documents"][0]["source_file"], "[REDACTED]")

    def test_vlm_parsing_and_overfitting_guards(self):
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            pdf_path = _create_sample_annotated_pdf(tdir)
            bundle = extract_annotations_bundle(pdf_path, tdir / "out")

            p3_crop = next(c for c in bundle["visual_crops"] if c["channel"] == "flattened_stroke")
            raw_vlm = json.dumps({
                "crop_id": p3_crop["crop_id"],
                "is_annotation_not_figure": True,
                "markup_type": "cross_mark",
                "transcribed_note": "Closed-loop latency 180ms exceeds real-time safety margin",
                "target_manuscript_excerpt": "Sim-to-real latency is 180ms on CPU during closed-loop control.",
                "polarity_hint": "BLOCK",
                "severity_hint": "SHOULD_RAISE",
                "confidence": 0.92,
            })
            vf = parse_vlm_crop_result(raw_vlm, p3_crop, bundle["page_texts_index"][f"{p3_crop['doc_id']}:p3"])
            self.assertIsNotNone(vf)
            self.assertTrue(vf["excerpt_verified"])

            # Figure false-positive must be dropped
            self.assertIsNone(parse_vlm_crop_result(json.dumps({"is_annotation_not_figure": False}), p3_crop))

            mem_dir = tdir / "mem"
            _seed_memory_dir(mem_dir)
            state = load_memory_state(mem_dir)

            # Anti-overfitting checks: typo-only MUST_BLOCK -> TIER2_RADAR; bad targetCriterionId -> adopt; single-doc adopt MUST_BLOCK w/o fatal -> SHOULD_RAISE
            raw_llm = json.dumps([
                {
                    "action": "adopt",
                    "targetCriterionId": None,
                    "draftCriterion": {
                        "content": "Fix minor equation typo subscripts",
                        "severity": "MUST_BLOCK",
                        "triggerCondition": "Typo in symbol",
                        "passCondition": "Fix typo",
                        "groundedIn": [],
                    },
                    "evidenceEpisode": [{
                        "manuscriptExcerpt": "Section 2 presents the kinematics equations cleanly.",
                        "reviewComment": "Typo in equation symbol subscript",
                        "verdict": "BLOCK",
                        "paperMeta": {"doc_id": bundle["documents"][0]["doc_id"], "page": 1},
                    }],
                },
                {
                    "action": "supersede",
                    "targetCriterionId": "non_existent_id",
                    "draftCriterion": {
                        "content": "Report latency distribution across episodes",
                        "severity": "MUST_BLOCK",
                        "triggerCondition": "Missing variance",
                        "passCondition": "Report variance",
                        "groundedIn": [],
                    },
                    "evidenceEpisode": [{
                        "manuscriptExcerpt": "Table 1: Real-robot grasping success rate (n=5 trials).",
                        "reviewComment": "Need variance check",
                        "verdict": "BLOCK",
                        "paperMeta": {"doc_id": bundle["documents"][0]["doc_id"], "page": 2},
                    }],
                },
            ])
            normalized = validate_and_normalize_proposals(raw_llm, bundle, state)
            self.assertEqual(len(normalized), 2)
            self.assertEqual(normalized[0]["draftCriterion"]["severity"], "TIER2_RADAR")
            self.assertTrue(normalized[0]["evidenceEpisode"][0]["excerptVerified"])
            self.assertEqual(normalized[1]["action"], "adopt")
            self.assertIsNone(normalized[1]["targetCriterionId"])
            self.assertEqual(normalized[1]["draftCriterion"]["severity"], "SHOULD_RAISE")

    def test_cli_heuristic_ingest_and_engine_proposal_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            pdf_path = _create_sample_annotated_pdf(tdir)
            mem_dir = tdir / "mem"
            out_dir = tdir / "ingest_out"
            _seed_memory_dir(mem_dir)

            rc = cli_main([
                "ingest",
                str(pdf_path),
                "--memory-dir",
                str(mem_dir),
                "--out",
                str(out_dir),
                "--vlm-mode",
                "none",
                "--synthesis-mode",
                "heuristic",
                "--apply-proposals",
            ])
            self.assertEqual(rc, 0)
            self.assertTrue((out_dir / "ingest_report.md").is_file())

            # Proposals entered proposals.jsonl as pending without mutating active nodes.jsonl yet
            proposals_file = mem_dir / "proposals.jsonl"
            self.assertTrue(proposals_file.is_file())
            rows = [json.loads(l) for l in proposals_file.read_text(encoding="utf-8").splitlines() if l.strip()]
            self.assertGreaterEqual(len(rows), 2)
            self.assertTrue(all(r["status"] == "pending" for r in rows))

            # Find supersede proposal escalating criterion:hw_force -> MUST_BLOCK and approve it via real engine
            sup = next((r for r in rows if r["action"] == "supersede" and r["targetCriterionId"] == "criterion:hw_force"), None)
            self.assertIsNotNone(sup)
            self.assertEqual(sup["draftCriterion"]["severity"], "MUST_BLOCK")

            eng = resolve_engine_dir()
            approve_js = """
            const path = require('path');
            const { MemoryEngine } = require(path.join(process.argv[1], 'engine/src/engine.js'));
            (async () => {
              const engine = await MemoryEngine.open({ dir: process.argv[2] });
              const out = engine.approveProposal(process.argv[3]);
              const cards = (await engine.recall('hardware validation')).review.cards.map(c => ({
                id: c.criterion.id, severity: c.criterion.severity
              }));
              const edges = engine.store.allEdges().filter(e => e.relation === 'SUPERSEDES');
              console.log(JSON.stringify({ outStatus: out.status, cards, supersedesCount: edges.length }));
              await engine.close();
            })();
            """
            res = subprocess.run(
                ["node", "--input-type=commonjs", "-e", approve_js, str(eng), str(mem_dir), sup["id"]],
                text=True,
                capture_output=True,
                check=True,
            )
            payload = json.loads(res.stdout)
            self.assertEqual(payload["outStatus"], "approved")
            self.assertEqual(payload["supersedesCount"], 1)
            self.assertEqual(payload["cards"][0]["severity"], "MUST_BLOCK")

    def test_figure_audit_detectors(self):
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            pdf_path = tdir / "audit_sample.pdf"
            im = Image.new("RGB", (140, 140), (245, 245, 245))
            draw = ImageDraw.Draw(im)
            draw.rectangle([15, 15, 120, 120], outline=(20, 90, 200), width=4)
            draw.line([20, 110, 115, 30], fill=(220, 40, 40), width=5)
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            png_bytes = buf.getvalue()

            doc = fitz.open()
            for pno in range(9):
                p = doc.new_page(width=595, height=842)
                p.insert_text((72, 72), f"Chapter page {pno + 1}", fontsize=11)
                if pno in (0, 4):
                    p.insert_image(fitz.Rect(72, 120, 240, 288), stream=png_bytes)
                if pno == 4:
                    p.insert_text((72, 320), "tiny label a", fontsize=5.5)
                    p.insert_text((140, 320), "tiny label b", fontsize=5.8)
                    p.insert_text(
                        (72, 360),
                        "Figure 2.1: Multi-panel setup (A) front (B) side (C) curve (D) failure.",
                        fontsize=10,
                    )
            doc.set_toc([
                [1, "摘要", 1],
                [1, "Method One", 2],
                [1, "Method Two", 5],
                [1, "Brief Preliminary Extension", 8],
                [1, "参考文献", 9],
                [1, "致谢", 9],
            ])
            doc.save(str(pdf_path))
            doc.close()

            rep = audit_pdf(pdf_path, min_vector_font_pt=7.2)
            self.assertTrue(rep["ok"])
            self.assertEqual(len(rep["tiny_font_pages"]), 1)
            self.assertEqual(rep["tiny_font_pages"][0]["page"], 5)
            self.assertGreaterEqual(len(rep["duplicate_figures"]), 1)
            self.assertEqual(rep["duplicate_figures"][0]["match_type"], "exact")
            self.assertEqual(len(rep["chapter_balance"]["thin_chapters"]), 1)
            self.assertEqual(rep["chapter_balance"]["thin_chapters"][0]["title"], "Brief Preliminary Extension")
            self.assertEqual([c["title"] for c in rep["chapter_balance"]["main_chapters"]], ["Method One", "Method Two", "Brief Preliminary Extension"])
            self.assertGreaterEqual(len(rep["dense_figure_candidates"]), 1)


if __name__ == "__main__":
    unittest.main()
