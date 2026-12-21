# Advisor-Memory-Engine

**An evolving academic paper review memory engine and interactive review workspace for DeepSeek Harness (DSH) and research groups.**  
Version **1.8.3** includes the **Edition 14** manuscript review pipeline, an empty JSONL memory store by default and zero npm runtime dependencies. Seven optional [domain packs](packs/README.md) provide 148 criteria and 490 contrastive anchors across 804 nodes and 644 edges. None presets a `MUST_BLOCK` rule. Chat recall uses offline bilingual BM25 ranking by default (`reviewTopK: 6`).

> **[For AI Agents: OnlyForAI.md](OnlyForAI.md)** · **[中文文档](README.md)** · **[Agent Setup Playbook](AGENT_INSTALL.md)** · **[Domain Packs](packs/README.md)** · **[PDF Ingestor Guide](pdf-ingestor/README.md)**

---

## Edition 14 review and local checks

Choose the focus for the next run on the five-position slider from draft revision to scientific review. This guides discovery and selection while keeping verification independent. Select a pending suggestion to link it to the PDF. Preview markers are excluded from exports.

The review panel shows parallel stages, elapsed time, stream attempts, reported tokens and retries. **Call breakdown** lists returned calls against those started so far. Reopen the manuscript to reconnect while DSH is running. **Cancel review** aborts the run without replacing previous comments. Sent requests may still incur charges. In-flight tasks do not survive an app restart.

Version 1.8.3 selects up to 12 new suggestions per manuscript. The mentor reviews each one before export. Additional suggestions remain deferred in the workspace, including protected overflow. Manual comments and previously approved or edited suggestions are preserved. The [workspace API](docs/edition14-memory.md) can restore a deferred suggestion for review. The budget applies after model calls. Full-text and image verification can add usage. The leftmost focus setting checks the introduction for motivation, argument structure, paragraph order and contributions. Verified suggestions can identify sentences to move or split. On a reread of the same unchanged manuscript, the plugin can prioritize rediscovered scientific concerns and flag narrowly supported pending questions from the previous review. The first review after upgrade establishes this history. Prior decisions and edits are excluded. Cross-paper matching and experimental automatic merging remain excluded.

For an upgrade, retain the existing archive, project settings and profiles. Run `npm run doctor` to check PDF support. If needed use `npm run setup:advisor -- --skip-seed --setup-python`.

Paper Linter checks label size, image DPI, repeated images and page overflow locally. Run `npm run build:rust` to build the native helpers from the bundled sources. The JS fallback requires no native npm modules. PDF measurement uses PyMuPDF with optional Tesseract for raster labels. The [mentor memory guide](docs/edition14-memory.md) covers project isolation, preference approval, withdrawal and A–E review priorities. Every suggestion still needs an individual decision.

The default `purposeReview` setting preserves separate questions about information flow, explanation, comparison and scope. A second reviewer checks physical assumptions and feasible alternatives. Captioned graphics undergo a separate scientific panel organization review. A reuse suggestion requires comparison of the actual pages. Multi-chapter excerpts with standalone chapter headings retain global page references across local readings and document-wide checks. Set this option to `false` for the Edition 12 path. Both configured providers can receive whole manuscripts and page images. Ensure the manuscript is authorized for both before enabling peer review.

**Mentor review is required.** Generated suggestions start in the sidebar. Approve or reject each one. Editing reopens the decision. Once all decisions have been saved, export creates a separate copy with approved suggestions and saved manual notes only. Finalize & Propose Memory is a separate action. Applying memory proposals requires another approval. The [offline review tool](engine/tools/build_mentor_queue.js) saves local decisions without modifying the PDF or the memory store.

The default `writingGuard` setting checks each proposed clarification against the strongest existing explanation and unresolved scientific questions. A distinct peer checks the wording against cited passages before publication. Disable both `purposeReview` and `writingGuard` for the Edition 11 workflow.

Auto Review reads the opening sequentially. The opening reader uses L0 principles and L2 examples to decide which inferences need clarification. If any remain, one full-text writing request checks evidence and scope with L1 standards and L2 cases. Evidence found later can substantiate an earlier edit. Unverified claims stay out of the PDF. Expand **Writing review** to inspect each decision separately. Chapter reviews, figure checks and follow-up questions can add multiple requests. Reviewers can inspect disagreements and incomplete citations before deciding. Scientific and visual checks remain independent.

The [guide](docs/writing-review.md) describes eight common criteria, [public revisions](docs/writing-evidence.md), published supervisory observations and [corpus counts](docs/writing-corpus-profile.json). Use a separate archive for each mentor. The full-text writing check can send approved private examples to the configured primary provider. The feedback tool reports local counts only.

## Edition 8 manuscript review

- **Full text and figures.** The primary model reviews the manuscript and reads rendered pages. Where PDF vector marks and ticks are available, the engine calibrates plot axes and compares visible values with reported statistics. A second model can independently read the same plot crops. When visible points differ from a reported statistic, check how the samples were selected and aggregated before judging the result.
- **Experimental scope.** The engine distinguishes simulation from hardware, controller commands from measured responses and safety limits, and training data from evaluation conditions. It checks adjacent-page citations and merges overlapping requests while preserving distinct questions. Inspect **Experimental scope** in the Viewer for the source passages, model disagreements and edits. The new checks focus on English robotics papers. Verify uncertain findings and unavailable supplements manually.
- **Data sharing.** Before Auto Review, verify that the manuscript can be shared with every selected provider. Both models may receive the complete manuscript text, layout, review criteria and draft questions in multiple calls. Page images and plot crops pass through DSH attachments and may be retained. The workspace also caches rendered pages locally.
- **Model selection.** In [Cordis configuration](cordis.patch.yml), `peerModel: 'auto'` pairs `deepseek-v4.1-flash-1017` and `qwen3.8-flash` in either direction. Other models require an explicit peer ID for cross-checking. An empty `peerProvider` uses the primary provider. Register both models in DSH and verify image support for visual checks. For single-model text review, set both `peerModel: ''` and `visualReview: false`. Disabling images alone still permits peer text review.

## Native DSH Desktop setup

1. DSH Desktop 0.2.1-rc.2 reserves the desktop profile for Electron. Use Desktop plugin management for [v1.8.3](https://github.com/xxxxxxyp-bot/advisor-memory-engine/releases/tag/v1.8.3). For a linked checkout, preserve the link and profile settings, update the checkout and restart. For isolated CLI testing with the downloaded package, run `dsh plugin --profile advisor-test add ./advisor-memory-engine-1.8.3.tgz`. If pnpm blocks setup, allow only the verified plugin or run `npm run setup:advisor -- --skip-seed --setup-python` from the package root. Check `npm run doctor` before reviewing.
2. Reopen Desktop and check `advisor_list_packs` for the plugin's Python and PyMuPDF status. The native plugin uses [package.json](package.json) and [cordis.patch.yml](cordis.patch.yml). The legacy `install:integration` script only patches OneBot.
3. Ask the agent to list packs and install a suitable pack or subset. The optional `robotics-embodied-ai-global` pack uses full-manuscript extraction. See the [setup playbook](AGENT_INSTALL.md) for historical imports and permissions.

## Registered DSH Agent Tools (9)

- `advisor_list_packs` — list optional domain `packs/`, per-criterion anchor counts, and live store/Python status
- `advisor_install_pack` — hot-load a pack, selective subset (`includeCriteriaIds` / `includeKeywords` graph closure), clean empty init, `clearDemoPapers`, and `--setup-python`
- `advisor_discover_history` — recursively scan historical folders, separating annotated PDFs & companion review notes from unannotated files
- `advisor_ingest_pdf` — extract Mac highlights, sticky notes, flattened handwriting, `cleanPdf` diffs, and `reviewText` into pending proposals (`inputPath` or `inputPaths`)
- `advisor_audit_pdf` — deterministic pre-review check (reused graphics and chapter structure)
- `advisor_recall` — retrieve matching active criteria via offline bilingual BM25 Top-K (or hybrid semantic) ranking with optional `topK` override and guaranteed `MUST_BLOCK` retention
- `advisor_propose` / `advisor_decide_proposal` — propose and approve/reject rule evolutions
- `advisor_export_pdf` — export reviewed PDF with uniform native `Advisor` sticky notes & highlights (rejected notes omitted)

## Verification & License

From a source checkout with Node 18+ and a Python 3.9+ environment containing PyMuPDF and Pillow, run these checks without installing into Desktop.

```bash
npm test
PYTHONPATH=pdf-ingestor python3 -m unittest discover -s pdf-ingestor/tests -v
```

Released under the [MIT License](LICENSE). Built upon [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph).
