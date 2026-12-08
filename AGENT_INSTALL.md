# Agent Installation & Conversational Setup Playbook (`AGENT_INSTALL.md`)

> **Machine-Readable Architecture & Operations Dossier**: Read **[`OnlyForAI.md`](OnlyForAI.md)** first for full agent provenance, invariants, and all tool/HTTP specs.

Everything after linking the plugin into DSH is designed to be **executed interactively in DSH chat by the Agent** via native plugin tools — no manual CLI commands required for the advisor.

---

## Phase 1: Bootstrap Plugin into DSH (Once)

```bash
git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
cd advisor-memory-engine
npm install        # runs postinstall check & auto-configures Python/PyMuPDF (macOS Apple Silicon & Windows 10+)
npm run doctor     # optional: inspect JSON diagnostics for Node, Python, uv, and PyMuPDF
npm run install:integration
```

> Restart / reload DSH so the 9 `advisor_*` tools and the `导师审稿记忆` panel are active.

---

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
  "clearDemoPapers": true,
  "setupPython": true
}
```
- Omit `includeCriteriaIds` / `includeKeywords` to install all criteria & anchors in the pack.
- Pass `"mode": "empty"` (plus `"force": true` only if the user confirms resetting existing nodes) to start blank.
- `clearDemoPapers: true` removes built-in sample manuscripts without touching any real uploaded PDF.
- `setupPython: true` sets up `pdf-ingestor/.venv` automatically if not ready yet.
- Changes take effect immediately in the active DSH memory & 3D Memory Graph without restarting DSH.

### 3. Auto-Discover & Ingest Pre-Agent Historical Advisor Files
When the user points to a folder of past student theses, reviewed papers, or review notes:
1. Call `advisor_discover_history({ "rootPath": "/path/to/history" })`.
   - Automatically identifies PDFs with native highlights/notes/handwriting strokes (`recommendedPdfPaths`), companion `.review.md`/`.review.txt` files, and standalone review letters (`recommendedReviewTexts`), while skipping plain unannotated papers.
2. Summarize the discovered files and ask/confirm selection (or auto-run on `recommendedPdfPaths`):
   - Call `advisor_ingest_pdf({ "inputPaths": [...recommendedPdfPaths] })`.
3. For standalone historical `.md`/`.txt` review files (`recommendedReviewTexts`): read them and submit synthesized rules via `advisor_propose`.
4. Remind the user to review and approve/reject the queued `Proposals` in DSH or the `导师审稿记忆` panel (`advisor_decide_proposal`).
