# Optional Domain Anchor Packages (`packs/`)

`Advisor-Memory-Engine` ships as a **clean, empty core program** by default. Domain-specific evaluation criteria and contrastive positive/negative paper anchors live here as optional, modular packages.

## Available Packs

| Pack ID | Domains | Contents | Install |
|---|---|---|---|
| [`robotics-embodied-ai`](robotics-embodied-ai/pack.json) | Robotics, Embodied AI, Tactile Sensing, Manipulation, VLA, 3D Vision, Sim-to-Real | 20 concepts, 4 stances, 26 criteria (`SHOULD_RAISE` / `TIER2_RADAR`), 78 contrastive anchors (128 nodes, 108 edges) | `npm run setup:advisor -- --pack robotics-embodied-ai` |

> All packs avoid pre-setting hard `MUST_BLOCK` veto rules (`0 MUST_BLOCK`). Advisors promote or customize strict blockers through the interactive Proposals queue or by importing their own historical review PDFs.

## Starting Clean vs. Installing a Pack

```bash
# 1. Start completely clean (empty memory, no demo manuscripts)
npm run setup:advisor -- --empty --no-demo --setup-python

# 2. List all available packs
npm run setup:advisor -- --list-packs

# 3. Install a domain pack (safe backup if directory has files; refuses to overwrite active memory unless --force is passed)
npm run setup:advisor -- --pack robotics-embodied-ai --no-demo --setup-python
```

## Contributing a New Domain Pack

Any research group (e.g., `nlp-llm`, `systems-ml`, `biomedical-imaging`) can export a sanitized memory snapshot (with **no private manuscript excerpts or personal info**) into `packs/<your-pack-id>/`:

1. `nodes.jsonl` (`concept`, `stance`, `criterion`, `episode` nodes — sanitized/publicly safe anchors only)
2. `edges.jsonl` (`conceptualized_as`, `grounded_in`, `supports`, `contradicts`, `exempts` edges)
3. `proposals.jsonl` (empty file `0` bytes)
4. `meta.json`
5. `pack.json` (metadata matching `packs/robotics-embodied-ai/pack.json`)
6. Register the entry in `packs/registry.json`.
