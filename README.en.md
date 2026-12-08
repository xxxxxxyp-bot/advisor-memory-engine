# Advisor-Memory-Engine

**An evolving academic paper review memory engine and interactive review workspace for DeepSeek Harness (DSH) and research groups.**  
Core repository ships **100% clean with zero private data and zero external npm runtime dependencies**. Domain-specific evaluation criteria are packaged as optional modular **`packs/`**, alongside a full **Pre-Agent Historical Work Bootstrapper** for importing years of macOS Preview / Apple Pencil annotated PDFs and review letters.

> **[中文文档](README.md)** · **[Agent Install Playbook](AGENT_INSTALL.md)** · **[Domain Packs](packs/README.md)** · **[PDF Ingestor Guide](pdf-ingestor/README.md)**

---

## Key Capabilities

1. **Clean Core + Modular Optional Domain `packs/`**
   - Default initialization creates a clean empty graph (`--empty`) without forcing domain assumptions.
   - Install optional distilled domain anchor packs matching your lab's field (e.g. [`robotics-embodied-ai`](packs/robotics-embodied-ai/pack.json): 20 concepts, 4 advisor stances, 26 contrastive criteria, 78 positive/negative anchors, `0` pre-set `MUST_BLOCK` rules).
2. **Pre-Agent Historical Advisor Data Import**
   - **`advisor_ingest_pdf`**: Extracts macOS Preview / PDF Expert / Zotero highlights, underlines, sticky notes, and strokes, flattened Apple Pencil / GoodNotes handwriting crops (`cleanPdf` pixel-diff supported), and companion plaintext/Markdown review files (`reviewText`).
   - All extracted preferences enter an isolated `Proposals` approval queue before ever touching active memory.
3. **3D Topology, Ferris-Wheel Queues & Trackpad-Smooth PDF Review**
   - **Overview**: Interactive 3D constellation graph (clean clutter-free nodes; click to inspect node details & connections) + two Ferris-wheel suspension queues (`Waiting for Check` / `To Do`) with evolving edition gradients.
   - **Review Workspace**: Smooth macOS trackpad two-finger pinch zoom (GPU-composited + zero-jump focal commit), continuous vertical PDF scroll, right-click `+ Add Annotation` manual cards, dynamic cross-pane SVG leader lines, AI `Accept / Reject / Reset`, and Manual `Save / Remove`.
   - **Uniform Native PDF Export**: Export directly to PDF with standard yellow highlights & sticky notes labeled uniformly as `Advisor` (rejected notes omitted; no AI vs. manual distinction).

---

## Agent-First Setup (Recommended)

Give this repository URL to your DSH Agent:

> "Follow `AGENT_INSTALL.md` in `https://github.com/xxxxxxyp-bot/advisor-memory-engine` to install the plugin for my research area (`<your field or blank>`), and optionally import my historical annotated PDFs in `<folder>`."

---

## Manual Quickstart

```bash
git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
cd advisor-memory-engine
npm run install:integration

# Inspect optional domain packs
npm run setup:advisor -- --list-packs

# Option A: Clean empty workspace + Python PyMuPDF setup
npm run setup:advisor -- --empty --no-demo --setup-python

# Option B: Install a domain pack + Python PyMuPDF setup
npm run setup:advisor -- --pack robotics-embodied-ai --no-demo --setup-python

# Run tests & launch standalone local viewer
npm test
npm run viewer
```

## License & Acknowledgments

Released under the [MIT License](LICENSE). Core graph storage, vector retrieval, and Cordis host wiring build upon [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph).
