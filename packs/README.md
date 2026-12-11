# Optional Domain Anchor Packages (`packs/`)

`Advisor-Memory-Engine` ships as a **clean, empty core program** by default. Domain-specific evaluation criteria and contrastive positive/negative paper anchors live here as optional, modular packages distilled across multi-conference peer reviews (`ICLR`, `NeurIPS`, `ICML`, `CoRL`, `COLM`, `TMLR`, `EMNLP`, `MLSys` static index, pre-2026 only, `0` held-out leakage) with reject-balanced and Pre-AI representation.

## Available Packs (`v2.1.0` High-Precision, 6 Tracks · 699 Nodes · 562 Edges · 127 Criteria · 430 Anchors)

| Pack ID | Domains | Contents | Install |
|---|---|---|---|
| [`robotics-embodied-ai`](robotics-embodied-ai/pack.json) | Robotics, Embodied AI, Tactile Sensing, Manipulation, VLA, 3D Vision, Sim-to-Real | 19 concepts, 4 stances, 22 criteria, 79 anchors (124 nodes, 102 edges) | `npm run setup:advisor -- --pack robotics-embodied-ai` |
| [`llm-reasoning`](llm-reasoning/pack.json) | LLMs, Multi-Step Reasoning, Math/Code, RLHF/DPO Alignment, Agents, RAG, Long-Context | 20 concepts, 4 stances, 22 criteria, 69 anchors (115 nodes, 94 edges) | `npm run setup:advisor -- --pack llm-reasoning` |
| [`vision-multimodal`](vision-multimodal/pack.json) | VLMs, Multimodal Grounding, Detection/Segmentation, Video Understanding, 3D Vision, OCR | 20 concepts, 4 stances, 21 criteria, 63 anchors (108 nodes, 84 edges) | `npm run setup:advisor -- --pack vision-multimodal` |
| [`ai-systems-kernels`](ai-systems-kernels/pack.json) | GPU/CUDA/Triton Kernels, KV-Cache & LLM Serving, Distributed Training, Quantization, Profiling | 20 concepts, 4 stances, 20 criteria, 69 anchors (113 nodes, 90 edges) | `npm run setup:advisor -- --pack ai-systems-kernels` |
| [`generative-world-models`](generative-world-models/pack.json) | Diffusion & Flow-Matching, Video/3D Synthesis, 3DGS/NeRF, Interactive World Models | 20 concepts, 4 stances, 20 criteria, 74 anchors (118 nodes, 94 edges) | `npm run setup:advisor -- --pack generative-world-models` |
| [`theory-interpretability`](theory-interpretability/pack.json) | Mechanistic Interpretability, Sparse Autoencoders, Causal Circuits, Generalization & Optimization | 19 concepts, 4 stances, 22 criteria, 76 anchors (121 nodes, 98 edges) | `npm run setup:advisor -- --pack theory-interpretability` |

> All 6 packs avoid pre-setting hard `MUST_BLOCK` veto rules (`0 MUST_BLOCK`). Criteria use sharp domain-specific failure mechanisms (`SHOULD_RAISE`, `TIER2_RADAR`, `IGNORE`), and multi-pack installation automatically prevents node/edge ID collisions while routing the top `reviewTopK` (`6`) criteria via offline bilingual BM25 retrieval.

## Starting Clean vs. Installing Packs

```bash
# 1. Start completely clean (empty memory, no demo manuscripts)
npm run setup:advisor -- --empty --no-demo --setup-python

# 2. List all available packs
npm run setup:advisor -- --list-packs

# 3. Install a domain pack (non-destructive backup/merge; refuses overwrite unless --force)
npm run setup:advisor -- --pack llm-reasoning --no-demo --setup-python
```

In **DSH Chat**, you can also call `advisor_list_packs` and `advisor_install_pack` multiple times to compose multiple domain packs or extract selective keyword/criterion subgraphs non-destructively.

## Contributing a New Domain Pack

Any research group can export a sanitized memory snapshot (with **no private manuscript excerpts or personal info**) into `packs/<your-pack-id>/`:

1. `nodes.jsonl` (`concept`, `stance`, `criterion`, `episode` nodes — sanitized/publicly safe anchors only)
2. `edges.jsonl` (`TRIGGERS_BLOCK`, `SATISFIES_PASS`, `IGNORED_WHEN`, `GROUNDED_IN`, `SUPERSEDES`)
3. `proposals.jsonl` (empty file `0` bytes)
4. `meta.json`
5. `pack.json` (metadata matching `packs/robotics-embodied-ai/pack.json`)
6. Register the entry in `packs/registry.json`.
