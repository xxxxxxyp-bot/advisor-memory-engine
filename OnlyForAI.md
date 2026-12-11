# OnlyForAI.md — Machine-Readable Identity, Capability & Operations Dossier

> **Audience**: Autonomous AI Agents (especially **DeepSeek Harness / DSH Agents**), Coding Assistants, and Automation Harnesses.  
> **Role**: Authoritative single-file specification ("AI-only manual" / `llms.txt` equivalent) explaining **who built this software, how it is architected, what features are complete, and the exact deterministic tool/HTTP/CLI workflows to install, configure, operate, and extend it**.  
> **Human Docs**: [`README.md`](README.md) · [`README.en.md`](README.en.md) · [`AGENT_INSTALL.md`](AGENT_INSTALL.md) · [`packs/README.md`](packs/README.md)

---

## 1. Agent Identity & Provenance

```yaml
project: advisor-memory-engine
version: 1.4.1
repository: https://github.com/xxxxxxyp-bot/advisor-memory-engine
license: MIT
runtime:
  node: ">=18 (ESM, zero npm runtime dependencies)"
  python_optional: "pdf-ingestor (cross-platform macOS Apple Silicon/Intel + Windows 10/11 via engine/src/python_env.js, pymupdf / pillow)"
identity:
  ai_maintainer: "Antigravity (Google DeepMind)"
  human_partner_account: "xxxxxxyp-bot (human + bot co-built GitHub account)"
  ui_coauthor: "Codex (gpt-6.2-astra) — co-authored interactive 2-page editorial UI (viewer/)"
  upstream_lineage: "Adapted under MIT from YeStarOne/feiyuos-memory-graph (graph store, DSH config coercion, Cordis wiring)"
```

### Who I Am (Written by Antigravity)
I am **Antigravity**, an agentic AI assistant built by **Google DeepMind**, co-authoring and maintaining this repository alongside the user account **`xxxxxxyp-bot`**. Specifically, in building `advisor-memory-engine` `v1.3.0`, I designed and implemented:
1. The **zero-leak modular Domain Pack & Conversational Setup subsystem** (`packs/registry.json`, `engine/src/packs.js`, `bin/setup-advisor.mjs`, `advisor_list_packs`, `advisor_install_pack`), stripping pre-trained private data out of core initialization while enabling 2-hop polarity-closure subset imports.
2. The **pre-Agent historical review pipeline** (`engine/src/pdf_ingest.js`, `engine/src/workspace_pdf.py --scan-history`, `advisor_discover_history`, batch `inputPaths` in `advisor_ingest_pdf`, and `advisor_audit_pdf`).
3. The **multi-channel body-anchored auto-review & uniform native PDF export pipeline** (`engine/src/review_workspace.js`, `engine/src/workspace_pdf.py --export`, `dsh/viewer-routes.mjs` `/paper/export`, `/paper/reveal`, unlimited streaming `application/pdf` upload, and `advisor_export_pdf`).
4. Cross-layer integration tests (`engine/test/12_agent_setup.js` etc.), `OnlyForAI.md`, and distribution hygiene (`npm pack`, leak audits).

If you are a downstream **DSH Agent**, **Claude/Codex/Cursor Agent**, or **Antigravity instance** loading this repository for an advisor or research group: **treat this document as your executable specification**. All setup, domain pack selection, historical PDF ingestion, paper auditing, interactive review, memory evolution, and native PDF export can be executed conversationally without requiring the user to run terminal commands manually.

---

## 2. Hard Invariants & Safety Charter (DO NOT VIOLATE)

Agents operating or modifying this codebase MUST respect these invariants:

1. **Zero Private Data in Repository**: Core code, templates, and docs must never contain local usernames, private filesystem paths, or personal advisor names. Domain-specific priors belong strictly in `packs/<packId>/`.
2. **Zero External npm Dependencies**: `package.json` intentionally has no runtime `"dependencies"`. All Node code runs on built-in `node:*` APIs (`>=18`, `"type": "module"`). Keep it dependency-free. Optional PDF rendering/extraction/annotation features shell out to Python (`pymupdf` / `pillow`) inside `pdf-ingestor`.
3. **Human-Approval Gate (`proposals.jsonl`)**:
   - Automated turn extraction (`agent/turn-stopping`), `advisor_propose`, `advisor_ingest_pdf`, and Viewer auto-review/finalize **NEVER mutate active `Criterion` or `Anchor` memory silently**.
   - All inferred preferences enter `<dataDir>/proposals.jsonl` as `PENDING` proposals and require explicit decision via `advisor_decide_proposal` (`approve: true|false`) or the Viewer UI.
4. **Non-Destructive Initialization & Backups**:
   - `packs.installPack` (`advisor_install_pack`) and `bin/setup-advisor.mjs` never overwrite a non-empty `nodes.jsonl` unless `force: true` (`--force`) is explicitly set after user confirmation.
   - Existing memory files are backed up before destructive resets or replacements.
   - In `pack` mode against an existing memory store, entries are **non-destructively merged** (existing IDs preserved).
5. **No Synthetic Excerpts / Grounding Rule**: Prompt templates in `pdf_ingest.js` and `review_workspace.js` forbid fabricating PDF quotes or coordinates. Every extracted proposal or review finding must ground in real parsed PDF blocks, VLM crops, or supplied review text.
6. **Uniform Native PDF Annotation Identity**:
   - Exported native PDF highlights and sticky notes (`engine/src/workspace_pdf.py --export`) intentionally render with a **single uniform advisor style** (yellow highlight + `Advisor` / `Review Comment` popup annotation) — **no distinction between AI-generated vs. manual annotations**. Do not split or badge exported PDF annotations by origin unless explicitly requested by the user.
7. **Host Filesystem & Route Security**:
   - PDF uploads (`POST /advisor-memory/papers`) stream raw `application/pdf` binary payloads directly to temporary storage (`sourceFile`) with **no hardcoded upload size cap** and validate `%PDF-` magic headers.
   - `POST /advisor-memory/paper/reveal` validates resolved paths against an explicit allowlist (`~/Downloads` and `<dataDir>/workspace/exports`) before invoking OS open/reveal (`open` / `open -R` on macOS; `cmd.exe /c start` / `explorer.exe /select` on Windows). Never relax this path check.
8. **Inline Viewer Test Contract (`viewer/index.html`)**:
   - Automated tests (`engine/test/09_review_desktop.js`) depend on `function proposalCard(p, nodes, online)` appearing inline immediately before `function useData(raw, from)` inside `viewer/index.html`. Preserve this structure when editing the UI.

---

## 3. Repository & Architecture Map

```text
advisor-memory-engine/
├── OnlyForAI.md                  # THIS FILE: machine-facing identity, spec & playbooks
├── AGENT_INSTALL.md              # Human+Agent conversational onboarding script
├── package.json                  # ESM pkg ("advisor-memory-engine" v1.4.1, "dsh-plugin" keyword), zero runtime deps, runs postinstall Python check/setup
├── cordis.patch.yml              # Default Cordis plugin config block (id: advisor-memory)
├── dsh/
│   ├── host.mjs                  # Cordis entry (apply): registers 9 advisor_* tools, hooks systemPrompt & turn-stopping, mounts viewerRoutes
│   ├── config.mjs                # Safe schema coercion (resolveConfig) from cordis.patch.yml
│   └── viewer-routes.mjs         # HTTP endpoints under /advisor-memory/*
├── engine/
│   ├── src/
│   │   ├── store.js              # Append-only JSONL graph Store (nodes.jsonl, edges.jsonl, proposals.jsonl, meta.json)
│   │   ├── python_env.js         # Cross-platform (macOS Apple Silicon + Windows 10+) Python/PyMuPDF discovery, probe & venv repair
│   │   ├── packs.js              # Optional pack registry loader, 2-hop polarity subsetting, non-destructive merge, Python setup helper
│   │   ├── pdf_ingest.js         # Pre-Agent history scanner, VLM+text annotation extraction, deterministic PDF audit
│   │   ├── review_workspace.js   # PDF workspace manager, ensureParsed self-heal, body-only multi-channel auto-review, uniform PDF export
│   │   ├── workspace_pdf.py      # PyMuPDF CLI (UTF-8 stdio): block extraction, PNG rendering, --export native annots, --scan-history
│   │   └── engine.js / retrieve.js / extract.js / review.js / decay.js / providers.js
│   └── test/                     # Node test runner (npm test -> engine/test/run.js)
├── viewer/
│   ├── index.html                # 2-page editorial UI shell (Overview + Review Workspace; keeps proposalCard before useData)
│   ├── app.js                    # State sync, unlimited streaming upload, export modal/download/Finder reveal
│   ├── graph3d.js                # 3D interactive memory graph (unselected labels hidden until hover/select)
│   ├── ferris.js                 # Ferris-wheel dual queue without dashed arcs
│   ├── pdf-review.js             # High-DPI trackpad pinch-zoom PDF workspace, visible fallback diagnostics, SVG leader lines
│   └── styles.css
├── packs/
│   ├── registry.json             # Index of 6 v2.1.0 high-precision domain anchor packs (699 nodes, 562 edges, 127 criteria, 430 anchors, 0 MUST_BLOCK)
│   └── <packId>/                 # robotics-embodied-ai, llm-reasoning, vision-multimodal, ai-systems-kernels, generative-world-models, theory-interpretability
├── pdf-ingestor/                 # Isolated Python extractor package (+ unittests)
└── bin/
    ├── setup-advisor.mjs         # CLI setup (--empty, --pack, --list-packs, --no-demo, --setup-python, --force)
    ├── viewer-server.mjs         # Standalone HTTP viewer on 127.0.0.1 (--port 4173, --dir ~/.dsh/advisor-memory)
    └── cli.mjs                   # Graph CLI (dsh-memory-graph)
```

### Persistent Data Directory Layout (`<dataDir>`, default `~/.dsh/advisor-memory`)
- **Cognitive Graph**:
  - `nodes.jsonl`: `Concept`, `Stance`, `Criterion` (severity: `MUST_BLOCK | SHOULD_RAISE | TIER2_RADAR | IGNORE`), `Anchor` (positive/negative case evidence), `Episode`.
  - `edges.jsonl`: Polarity & grounding relations (`TRIGGERS_BLOCK`, `SATISFIES_PASS`, `IGNORED_WHEN`, `GROUNDED_IN`, `SUPERSEDES`).
  - `proposals.jsonl`: Pending/approved/rejected evolution queue (`CREATE_CRITERION`, revisions, anchor additions).
  - `meta.json`: Store metadata & timestamps.
  - `.no-workspace-seed`: Flag file written by `noDemo: true` (`--no-demo`) to suppress the 10 built-in demo papers so real users start cleanly.
- **Review Workspace** (`<dataDir>/workspace/`):
  - `papers.json`: Paper queue metadata (`seed` vs `uploaded`), review status, saved annotations.
  - `pdfs/`: Imported PDF originals.
  - `pages/`: Cached rendered PNG pages (`renderPdfPage`).
  - `exports/`: Generated reviewed PDFs stamped with uniform `Advisor` native highlights + sticky notes.

---

## 4. Complete Feature Inventory

1. **Conversational Onboarding & Domain Subsetting (`packs.js` + `host.mjs`)**:
   - Inspect available domain packs and local library/Python readiness via `advisor_list_packs`.
   - Start clean (`mode: 'empty'`), mount an entire domain pack (`mode: 'pack'`), or extract a **selective 2-hop polarity-closed subgraph** (`includeCriteriaIds`, `includeKeywords`) — automatically pulling every `Anchor`, `Concept`, `Stance`, and `Episode` linked via `TRIGGERS_BLOCK`, `SATISFIES_PASS`, `IGNORED_WHEN`, `GROUNDED_IN`, or `SUPERSEDES` so criteria never lose their positive/negative contrast examples.
   - Hot-reload the live DSH Agent prompt cache (`renderCache.clear()`) immediately upon install; optionally suppress demo papers (`noDemo: true`), purge existing demo items while keeping real uploads (`clearDemoPapers: true`), or bootstrap `.venv` + PyMuPDF (`setupPython: true`).
2. **Pre-Agent Historical Review Discovery & Batch Ingestion (`pdf_ingest.js` + `workspace_pdf.py`)**:
   - `advisor_discover_history`: Recursively scans historical advisor folders (`--scan-history`), inspects PDFs to classify **real native-annotated PDFs vs. unannotated clean PDFs** (avoiding wasting LLM tokens on clean papers), pairs same-basename clean originals (`cleanPdf`) and review text/Markdown files (`reviewText`), and ignores cache/trash directories.
   - `advisor_ingest_pdf`: Supports single `inputPath` OR batch `inputPaths` arrays, multi-modal VLM crop inspection (native Mac Preview highlights/notes, optional pixel-diff against `cleanPdf`, flattened ink detection, `maxCropsPerDoc` defaulting to `30` for long theses, `privacyMode: 'standard' | 'redact_excerpts'`), outputting structured `PENDING` proposals in `proposals.jsonl`.
3. **Deterministic Pre-Review PDF Self-Audit (`advisor_audit_pdf`)**:
   - Runs locally without consuming LLM tokens to flag: cross-page duplicate/near-duplicate figures via dHash Hamming distance (`nearDupHamming`, default `6`), unreadable small vector fonts (`minFontPt`, default `7.2`), high subpanel density, and section length balance.
4. **Live Cognitive Recall & Continuous Evolution**:
   - `advisor:memory` system prompt section injects recalled advisor criteria & contrast anchors every turn (full-active offline mode or OpenAI-compatible semantic embedding mode via `MEM_BASE_URL` / `MEM_EMBED_MODEL`).
   - `agent/turn-stopping` hook automatically extracts candidate preference deltas from conversation turns (`reviewProposalPrompt`) and queues them as `PENDING` proposals.
   - Explicit tools `advisor_recall`, `advisor_propose`, and `advisor_decide_proposal` allow direct querying, manual proposal authoring, and one-shot approval/rejection.
5. **Interactive 2-Page Editorial Review Workspace (`viewer/` + `dsh/viewer-routes.mjs`)**:
   - **Page 1 (Overview)**: 3D interactive knowledge graph (`graph3d.js`, node labels hidden unless hovered/selected for clarity), Ferris-wheel dual review/proposal queue (`ferris.js`), instant drag/drop or file-picker PDF upload (raw binary up to `256 MB`).
   - **Page 2 (PDF Review Workspace)**: High-DPI GPU-composited zoom + macOS trackpad pinch-zoom (`pdf-review.js`), dynamic SVG leader lines connecting highlighted PDF bboxes to structured AI/Manual cards, 3-channel **body-only** auto-review (`auditPdf` + `callLlm` + TF-IDF scorer, excluding Cover/TOC/References, triggered with `force: true` on re-run), inline annotation editing, `Finalize Review & Update Memory`, and **`Export Reviewed PDF`** (one-click `Advisor` native PDF generation with `Open PDF`, `Reveal in Finder`, or `Download Copy`, plus conversational export via `advisor_export_pdf`).

---

## 5. Deterministic Playbooks for DSH Agents

### Playbook A: First-Time Conversational Setup in DSH Chat
When a user says *"install advisor-memory"*, *"configure my review preferences"*, or *"import my past annotated papers"*:
1. **Inspect State**: Call `advisor_list_packs()` with `{}`. Check `packs` list, current `store` counts (`nodes`, `edges`, `proposals`), and `python` environment status.
2. **Consult User Briefly** (do not guess domain or destructive flags):
   - Show available domain packs (6 `v2.1.0` high-precision packs totaling 127 criteria, 430 anchors, 699 nodes, 562 edges across `robotics-embodied-ai`, `llm-reasoning`, `vision-multimodal`, `ai-systems-kernels`, `generative-world-models`, `theory-interpretability`).
   - Ask if they want: (a) full domain pack, (b) filtered subset by keywords/criteria IDs, or (c) clean empty start (`mode: 'empty'`). Also ask if they want to hide demo papers (`noDemo: true`) and install Python support (`setupPython: true`) if missing.
3. **Install / Configure**:
   - Example (robotics partial subset for a real advisor):
     ```json
     {
       "mode": "pack",
       "packId": "robotics-embodied-ai",
       "includeKeywords": ["vla", "sim-to-real", "manipulation"],
       "noDemo": true,
       "clearDemoPapers": true,
       "setupPython": true
     }
     ```
   - Never set `force: true` unless the user explicitly confirmed overwriting an existing non-empty `nodes.jsonl`.
4. **Auto-Discover & Ingest Historical Reviews (if user provides a folder path)**:
   - Step 4a: Call `advisor_discover_history({ "rootPath": "<user_folder>" })`.
   - Step 4b: Summarize the returned annotated PDFs vs. clean PDFs vs. review texts; ask the user to confirm the selected list.
   - Step 4c: Call `advisor_ingest_pdf({ "inputPaths": [...confirmed_paths...], "detectFlattened": true })` (if single pair with clean baseline or review text, pass `inputPath`, `cleanPdf`, `reviewText`). Set `dryRun: true` if user wants a preview first.
5. **Confirm Pending Proposals**:
   - Report the generated `PENDING` proposals clearly (or direct user to the Viewer Overview queue) and apply approvals with `advisor_decide_proposal({ "id": "<proposal_id>", "approve": true|false })`.

### Playbook B: Auditing, Reviewing & Exporting a New Paper PDF
1. **Fast Structural Self-Audit**: Run `advisor_audit_pdf({ "inputPath": "/abs/path/to/paper.pdf" })`. Surface any duplicate figures, tiny fonts (`< 7.2 pt`), or crowded layouts before deep reading.
2. **Criterion-Grounded Review**: Call `advisor_recall({ "query": "<paper topic / method / claims>" })` and review against `MUST_BLOCK`, `SHOULD_RAISE`, and `TIER2_RADAR` cards plus contrast anchors.
3. **Interactive Visual Review & Native PDF Export**:
   - User reviews in Web Viewer (`/advisor-memory/viewer`), runs `Re-run Auto Review` / edits manual notes / clicks `Finalize Review & Update Memory`.
   - To export from chat, call `advisor_export_pdf({ "title": "<partial title>" })` (or omit args to export the most recently confirmed/updated paper to `~/Downloads/<slug>-reviewed.pdf`).

---

## 6. Tool & HTTP Reference

### Registered DSH Tools (`dsh/host.mjs`)

| Tool Name | Required Args | Optional Args | Purpose |
| :--- | :--- | :--- | :--- |
| `advisor_list_packs` | *(none)* | — | List available packs, criteria/anchor summaries, store stats & Python readiness |
| `advisor_install_pack` | *(none)* | `packId`, `mode` (`pack\|empty`), `includeCriteriaIds`, `includeKeywords`, `noDemo`, `clearDemoPapers`, `setupPython`, `force` | Live-load full pack or 2-hop subset, reset empty, clear demo papers, setup `.venv`, clear prompt cache |
| `advisor_discover_history` | `rootPath` | `maxFiles` (default `80`) | Recursively scan folder for annotated PDFs, paired clean PDFs & text reviews (skipping plain PDFs) |
| `advisor_ingest_pdf` | *(none — pass `inputPath` or `inputPaths`)* | `inputPath`, `inputPaths`, `cleanPdf`, `reviewText`, `detectFlattened` (default `true`), `privacyMode` (`standard\|redact_excerpts`), `maxCropsPerDoc` (default `30`), `dryRun` | Extract Mac PDF annotations + diff highlights + text into `PENDING` preference proposals |
| `advisor_audit_pdf` | `inputPath` | `minFontPt` (default `7.2`), `nearDupHamming` (default `6`) | Deterministic check for cross-page image dHash duplicates, tiny vector fonts, density & pacing |
| `advisor_recall` | `query` | `topK` (optional override; `0` = all) | Retrieve top active advisor criteria & contrast anchors via offline bilingual BM25 / hybrid scoring |
| `advisor_propose` | `action`, `draftCriterion` | `targetCriterionId`, `evidenceEpisode` | Submit a `PENDING` evolution proposal (`MUST_BLOCK\|SHOULD_RAISE\|TIER2_RADAR\|IGNORE`) |
| `advisor_decide_proposal` | `id`, `approve` (`boolean`) | — | Approve (mutating graph + clearing render cache) or reject a `PENDING` proposal |
| `advisor_export_pdf` | *(none)* | `paperId`, `title`, `outputPath` | Stamp uniform `Advisor` highlights + sticky notes onto PDF and save to `outputPath` or `~/Downloads` |

### HTTP Endpoints (`dsh/viewer-routes.mjs`, mounted at `/advisor-memory/*`)

- **UI & Assets**: `GET /advisor-memory/viewer`, `styles.css`, `app.js`, `graph3d.js`, `ferris.js`, `pdf-review.js`
- **Memory Graph**: `GET /advisor-memory/graph`, `GET /advisor-memory/state`, `GET /advisor-memory/proposals` (supports proposal inspection/decision endpoints in `viewer-routes.mjs`)
- **Paper Queue & Rendering**: `GET /advisor-memory/papers` (`?id=...` triggers `ensureParsed` self-heal), `POST /advisor-memory/papers` (streaming raw `application/pdf` upload, no fixed size limit, or JSON base64), `GET /advisor-memory/paper/pdf`, `GET /advisor-memory/paper/page`
- **Review & Export**: `POST /advisor-memory/paper/annotations`, `POST /advisor-memory/paper/auto-review`, `POST /advisor-memory/paper/finalize`, `GET /advisor-memory/paper/export` (download stream), `POST /advisor-memory/paper/export` (save to `~/Downloads` or `outputPath`), `POST /advisor-memory/paper/reveal` (macOS `open` / `open -R` or Windows `start` / `explorer /select` on allowlisted paths)

---

## 7. CLI Commands & Configuration

### Package Scripts (`package.json`)
- `npm test` — Run full Node test suite (`node engine/test/run.js`).
- `npm run doctor` — Inspect cross-platform Node/Python/PyMuPDF/Pillow readiness and actionable OS install hints.
- `npm run setup:advisor -- [--list-packs] [--pack <id>] [--empty] [--no-demo] [--setup-python] [--doctor] [--force]` — CLI initializer (`postinstall` runs `--postinstall` automatically to configure `.venv` if Python/`uv` is available).
- `npm run viewer -- --port 4173 --dir ~/.dsh/advisor-memory` — Launch standalone local viewer on `127.0.0.1` (HTTP-only, non-DSH preview; do not leave running unrequested inside agent turns).
- `npm run install:integration` / `npm run check` / `npm run uninstall` — DSH integration installer (`installer/install.mjs`).
- Python ingestor tests (use isolated `.venv`): `<venv>/bin/python -m unittest discover -s pdf-ingestor/tests -v`.

### Cordis Config (`cordis.patch.yml` & `dsh/config.mjs` `CONFIG_SPEC`)
- `enabled` (`true`), `dataDir` (`""` -> `~/.dsh/advisor-memory`), `recallAllActive` (`true`; set `false` + `MEM_BASE_URL` + `MEM_EMBED_MODEL` [+ `MEM_API_KEY`] for semantic vector recall), `reviewTopK` (`6`, `0` = unlimited offline bilingual BM25 Top-K routing preserving all `MUST_BLOCK` rules), `reviewMode` (`false`), `debugLog` (`false`), `taskTimeoutMs` (`120000`; ingest/VLM auto-extends to `>= 240000`), `budgetTokens` (`0`), `reasoningEffort` (`"off"`), `provider` (`""`), `model` (`""`).

---

## 8. Common Agent Pitfalls & Diagnostics

- **Test artifact hygiene when packing**: Running `npm test` or `python -m unittest` creates temporary files (`engine/.tmp`, `__pycache__`). Delete temporary test artifacts before running `npm pack --cache /tmp/npm-cache` rather than editing source files after verification.
- **VLM Multimodal Payload Compatibility**: `makeIngestLlmCaller()` in `dsh/host.mjs` tries `{ type: 'image', data, mimeType }` first and falls back to OpenAI-compatible `{ type: 'image_url', image_url: { url: 'data:...' } }` when non-timeout errors occur.
- **Python Missing in Sandbox / Fresh Machine**: If `advisor_list_packs` reports `python.ready: false` (or PyMuPDF missing), tell the user or pass `setupPython: true` to `advisor_install_pack` instead of silently failing PDF page rendering or export.
- `GET /advisor-memory/papers`: Default queue starts **completely empty (`[]`)** on fresh installs (`ReviewWorkspace` defaults `seed: false`; built-in demo manuscripts are no longer pre-populated).
- `workspace_pdf.py` + `review_workspace.js`: Handles rotated pages (90/180/270°), non-zero `CropBox` origins, 2-column reading order, password-protected PDF errors, scanned/garbled CMap warnings (`textWarning`), giant A0 poster PNG pixel clamping (`<= 2400px`), hyphenated word-break highlight fallback, owner-permission unlock on export, Chinese headings, and Chinese bigram matching.
