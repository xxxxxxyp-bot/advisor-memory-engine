# Advisor-Memory-Engine

**An evolving academic paper review memory engine and interactive review workspace for DeepSeek Harness (DSH) and research groups.**  
Core repository ships **100% clean with zero private data and zero external npm runtime dependencies**, alongside **6 modular `v2.1.0` high-precision domain packs** (`robotics-embodied-ai`, `llm-reasoning`, `vision-multimodal`, `ai-systems-kernels`, `generative-world-models`, `theory-interpretability` — 699 nodes, 562 edges, 127 domain-sharp criteria, 430 contrastive anchors, 0 `MUST_BLOCK`) and an offline bilingual BM25 Top-K retrieval engine (`reviewTopK: 6`). Domain pack discovery, multi-pack composition, selective anchor subset installation, Python environment setup, and historical annotated-PDF discovery + ingestion are all exposed directly as **DSH Agent tools**.

> **[For AI Agents: OnlyForAI.md](OnlyForAI.md)** · **[中文文档](README.md)** · **[Agent Setup Playbook](AGENT_INSTALL.md)** · **[Domain Packs](packs/README.md)** · **[PDF Ingestor Guide](pdf-ingestor/README.md)**

---

## Agent-First Conversational Setup

1. Link the plugin once into DSH (`npm install` automatically checks & configures cross-platform Python + PyMuPDF for macOS Apple Silicon & Windows 10+; verify anytime with `npm run doctor`):
   ```bash
   git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
   cd advisor-memory-engine
   npm install && npm run install:integration
   ```
2. Inside DSH chat, tell the Agent:
   > "List available Advisor Memory packs and anchors (`advisor_list_packs`), install the matching pack/subset without demo papers and set up Python (`advisor_install_pack`), then scan my historical review folder (`advisor_discover_history`) and ingest the annotated PDFs (`advisor_ingest_pdf`)."

## Registered DSH Agent Tools (9)

- `advisor_list_packs` — list optional domain `packs/`, per-criterion anchor counts, and live store/Python status
- `advisor_install_pack` — hot-load a pack, selective subset (`includeCriteriaIds` / `includeKeywords` graph closure), clean empty init, `clearDemoPapers`, and `--setup-python`
- `advisor_discover_history` — recursively scan historical folders, separating annotated PDFs & companion review notes from unannotated files
- `advisor_ingest_pdf` — extract Mac highlights, sticky notes, flattened handwriting, `cleanPdf` diffs, and `reviewText` into pending proposals (`inputPath` or `inputPaths`)
- `advisor_audit_pdf` — deterministic pre-review check (duplicate figures, tiny fonts, multi-panel density, chapter balance)
- `advisor_recall` — retrieve matching active criteria via offline bilingual BM25 Top-K (or hybrid semantic) ranking with optional `topK` override and guaranteed `MUST_BLOCK` retention
- `advisor_propose` / `advisor_decide_proposal` — propose and approve/reject rule evolutions
- `advisor_export_pdf` — export reviewed PDF with uniform native `Advisor` sticky notes & highlights (rejected notes omitted)

## Verification & License

```bash
npm test
python3 -m unittest discover -s pdf-ingestor/tests -v
```

Released under the [MIT License](LICENSE). Built upon [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph).
