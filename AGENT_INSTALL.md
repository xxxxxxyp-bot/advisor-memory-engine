# Agent Installation & Conversational Setup Playbook (`AGENT_INSTALL.md`)

> **Machine-Readable Architecture & Operations Dossier**: Read **[`OnlyForAI.md`](OnlyForAI.md)** first for full agent provenance, invariants, and all tool/HTTP specs.

Version **1.8.0** ships Edition 14 with local format checks and optional [project-scoped mentor memory](docs/edition14-memory.md). Run `npm run build:rust` from the package root to build local Rust helpers. Leave mentorId and projectId unset to retain an existing unscoped archive. The seven optional domain packs are listed in the [pack catalog](packs/README.md).

---

## Phase 1: Native DSH Desktop plugin

DSH Desktop 0.2.1-rc.2 reserves the desktop profile for Electron. Use Desktop plugin management for [v1.8.0](https://github.com/xxxxxxyp-bot/advisor-memory-engine/releases/tag/v1.8.0). For a linked checkout, preserve the link and profile settings, update the checkout and restart. For isolated CLI testing with the downloaded package, run `dsh plugin --profile advisor-test add ./advisor-memory-engine-1.8.0.tgz`. If pnpm blocks setup, allow only the verified plugin or run `npm run setup:advisor -- --skip-seed --setup-python` from the package root. Check `npm run doctor` before reviewing.

The DSH bundle loads [cordis.patch.yml](cordis.patch.yml) and [dsh/host.mjs](dsh/host.mjs). The separate `install:integration` script patches a legacy OneBot bridge. Reopen Desktop, check for the `导师审稿记忆` panel and call `advisor_list_packs({})` to verify the tools and Python environment.

For a source-only check, run `npm test` and `npm run doctor` from a checkout. These checks do not require a Desktop installation. The npm postinstall hook can set up Python. It leaves workspace records intact. For upgrades retain the current archive path and scope. Use `--skip-seed` for Python setup. Never force a reset during an upgrade. Set `ADVISOR_SKIP_POSTINSTALL=1` to skip this hook.

### Review permissions and model settings

- Auto Review selects up to 12 new AI suggestions per paper for mentor decisions. Preserve all mentor edits and decisions during reruns. Deferred items stay outside approvals, memory decisions and PDF exports. Check `reviewCoverage.candidateBudget.overflowIds` for deferred protected items. Reviewers can restore individual suggestions through the workspace API before finalization. See [review policy](docs/edition14-memory.md).

- Edition 13 enables sequential reading and `purposeReview` by default. Long manuscripts can trigger additional chapter, figure and evidence checks. Set `purposeReview: false` to disable the Edition 13 additions.
- Leave all generated suggestions pending for the mentor. Editing an approved suggestion requires fresh approval. Exporting an annotated copy and proposing memories are separate actions, both gated on completed review.

- Check authorization for every provider before running Auto Review on a manuscript. The primary and peer providers may receive the full text, layout, criteria and draft questions repeatedly. DSH attachments can hold rendered pages and crops. The workspace keeps the PDF and cached images locally.
- Empty `model` and `provider` follow the current selection. The default `peerModel: 'auto'` pairs `deepseek-v4.1-flash-1017` with `qwen3.8-flash` in either direction. For other models, specify a distinct peer ID if needed. Empty `peerProvider` follows the primary provider. Verify that DSH has the required models registered and that image routes declare image input.
- Use `peerModel: ''` to disable the peer. Set `visualReview: false` to disable manuscript images. Set both for single-model text review. Check the Viewer for unavailable image or peer checks before interpreting the results.
- Historical annotation ingestion has a separate model path. It can send annotation crops and review text to the primary model even with `visualReview: false`. Its `dryRun` option skips proposal writes but can still make model calls.

## Phase 2: Conversational Configuration Inside DSH Chat

Once loaded in DSH, perform all domain selection, anchor filtering, environment setup, and historical data import through the plugin's native tools:

### 1. Inspect Available Packages, Anchors & Environment Status
Call `advisor_list_packs({})`.
- Returns `currentStatus` (`totalNodes`, `pythonReady`, `demoSeedDisabled`, etc.) and `packs[]` with full `criteriaCatalog` (`id`, `severity`, `content`, `triggerCondition`, `anchorCount`).
- Summarize available domain packages to the user and ask whether they want:
  - A full domain package,
  - Specific subsets/anchors (`includeCriteriaIds` or `includeKeywords`),
  - Or a completely empty memory (`mode: "empty"`).

### 2. Install Selected Package / Subset Live (Hot-Reloaded)
Call `advisor_install_pack`:
```json
{
  "packId": "robotics-embodied-ai",
  "mode": "pack",
  "includeKeywords": ["sim-to-real", "ablation", "baseline"],
  "noDemo": true,
  "setupPython": true
}
```
- Omit `includeCriteriaIds` / `includeKeywords` to install all criteria & anchors in the pack.
- Pass `"mode": "empty"` (plus `"force": true` only if the user confirms resetting existing nodes) to start blank.
- Leave `clearDemoPapers` off unless cleanup is requested. It removes workspace entries without a PDF path.
- `setupPython: true` sets up `pdf-ingestor/.venv` automatically if not ready yet.
- Changes take effect immediately in the active DSH memory & 3D Memory Graph without restarting DSH.

### 3. Auto-Discover & Ingest Pre-Agent Historical Advisor Files
When the user points to a folder of past student theses, reviewed papers, or review notes:
1. Call `advisor_discover_history({ "rootPath": "/path/to/history" })`.
   - Automatically identifies PDFs with native highlights/notes/handwriting strokes (`recommendedPdfPaths`), companion `.review.md`/`.review.txt` files, and standalone review letters (`recommendedReviewTexts`), while skipping plain unannotated papers.
2. Summarize the files in scope. Import only authorized selections and use the agreed model route.
   - Call `advisor_ingest_pdf({ "inputPaths": [...recommendedPdfPaths] })`.
3. For standalone historical `.md`/`.txt` review files (`recommendedReviewTexts`): read them and submit synthesized rules via `advisor_propose`.
4. Remind the user to review and approve/reject the queued `Proposals` in DSH or the `导师审稿记忆` panel (`advisor_decide_proposal`).
