# Agent Installation Playbook (`AGENT_INSTALL.md`)

This file is written for DSH Agents (and other coding Agents) installing **Advisor-Memory-Engine** from GitHub for a user.

## Step 1: Clone & Install the DSH Plugin

```bash
git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
cd advisor-memory-engine
npm run install:integration
```

> Note: `npm run install:integration` links `advisor-memory-engine` into `~/.dsh/profiles/desktop` (or `--profile <dir>`) and registers the Cordis plugin patch safely.

## Step 2: Inspect Available Domain Packs & Match the User's Field

Read `packs/registry.json` (or run `npm run setup:advisor -- --list-packs`):

- If a domain pack matches the advisor's research area (for example `robotics-embodied-ai` for robotics, embodied AI, tactile sensing, VLA, 3D vision, sim-to-real):
  ```bash
  npm run setup:advisor -- --pack robotics-embodied-ai --no-demo --setup-python
  ```
- If the advisor wants a **completely blank slate** (or works in an uncovered discipline):
  ```bash
  npm run setup:advisor -- --empty --no-demo --setup-python
  ```
- Never pass `--force` unless the user explicitly asks to overwrite an existing `~/.dsh/advisor-memory` graph.
- Omit `--no-demo` only if the user explicitly wants sample demo manuscripts in their review queue.

## Step 3: Optional — Bootstrap from Pre-Agent Historical Work

If the advisor already has years of **pre-Agent historical data** (annotated student PDFs, Apple Pencil / macOS Preview highlights, clean-vs-annotated pairs, or historical plaintext/Markdown review letters):

1. **Annotated PDF folders / files** -> invoke `advisor_ingest_pdf`:
   ```json
   {
     "inputPath": "/absolute/path/to/annotated_pdfs_folder",
     "privacyMode": "standard"
   }
   ```
   Optional parameters:
   - `cleanPdf`: path to un-annotated original PDF (enables exact pixel diff for flattened handwriting)
   - `reviewText`: path to companion `.txt` / `.md` review comments
   - `dryRun: true`: preview extracted criteria without queuing proposals

2. **Standalone Markdown / text review archives** -> read the historical review texts, distill recurring criteria with contrastive excerpts, and call `advisor_propose` so each rule lands in the `Proposals` queue for explicit advisor approval (`approved` vs `rejected`).

## Step 4: Verify Installation

```bash
npm test
npm run check
```

To launch the UI outside DSH Desktop at any time:

```bash
npm run viewer
# http://127.0.0.1:4173/advisor-memory/viewer
```
