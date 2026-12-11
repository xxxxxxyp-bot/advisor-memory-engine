# Advisor-Memory-Engine · 导师审稿认知记忆与工作台

**面向 DeepSeek Harness (DSH) 与科研团队的可演化审稿记忆引擎与桌面工作区。**  
核心仓库**零预置私人数据、零 npm 运行时依赖**；安装配置、领域包与锚点筛选、历史批注文件自动发现与导入，**全部可以在 DSH 对话中直接交给 Agent 端到端完成**。

> **[AI Agent 专用架构与操作手册 OnlyForAI.md](OnlyForAI.md)** · **[English README](README.en.md)** · **[Agent 对话式配置剧本](AGENT_INSTALL.md)** · **[可选领域包目录](packs/README.md)** · **[Mac 批注导入器文档](pdf-ingestor/README.md)**

---

## 核心特性

1. **DSH 对话驱动的一站式配置（全程交给 Agent）**
   - **`advisor_list_packs`**：列出全部 6 个可选科研领域包（Packages `v2.1.0`：`robotics-embodied-ai`、`llm-reasoning`、`vision-multimodal`、`ai-systems-kernels`、`generative-world-models`、`theory-interpretability`，合计 127 条高特异度判据、430 个对比锚点、0 `MUST_BLOCK`），以及当前记忆库 / Python PDF 环境状态。
   - **`advisor_install_pack`**：支持全量或多包无冲突叠加挂载领域包、按 **`includeCriteriaIds` / `includeKeywords` 精准筛选引入部分判据及其闭合正反锚点**、初始化纯空白记忆库（`mode: "empty"`）、清理示例论文（`clearDemoPapers`）与自动安装 Python 环境（`setupPython`），**修改实时热生效，无需重启 DSH**；运行时通过零依赖双语 BM25 Top-K 检索（默认 `reviewTopK: 6`，始终保留 `MUST_BLOCK`）精准匹配当前稿件判据。
   - **`advisor_discover_history`**：离线递归扫描用户提供的历史文件夹，自动甄别含批注/手写画笔的 PDF 与配套审稿文本（跳过纯空白 PDF），返回推荐导入列表。
2. **Pre-Agent 历史工作数据无缝冷启动（`advisor_ingest_pdf` + `advisor_propose`）**
   - 直接接收 `advisor_discover_history` 选出的 `inputPaths` 列表，或单个目录/文件；支持 macOS 预览高亮/便签、Apple Pencil / GoodNotes 扁平化笔迹裁切、空白原稿差分（`cleanPdf`）以及历史 `.review.md`/`.review.txt`（`reviewText`）。
   - 所有抽取结果进入 `Proposals` 待审队列，经导师审批才生效，绝不私自篡改图谱。
3. **3D 交互记忆拓扑 + 摩天轮队列 + 丝滑 PDF 审批与统一导出**
   - **总览页**：3D 可旋转缩放记忆星图（未选中不显示文字保持清爽，点击节点高亮连边并展示详情）+ 双列摩天轮悬吊队列（`Waiting for Check` / `To Do` + 演进渐变版本号）。
   - **审批工作区**：左侧支持 macOS 触摸板双指丝滑捏合缩放（GPU 合成 + 定点提交）与连续滚动 PDF 阅览；右键插入黄色人工批注；点击 Marker 或卡片呈现跨栏动态 SVG 连线；AI 蓝卡支持 Accept / Reject / Reset，人工黄卡支持 Save / Remove。
   - **统一导师样式原生 PDF 导出（`advisor_export_pdf`）**：剔除 Rejected，仅将 Accepted + Saved 统一写入为标准黄色高亮与 `Comment` 气泡（作者统一为 `Advisor`，不暴露 AI/人工来源），在 DSH 面板内可直接保存至 `~/Downloads` 并一键用预览打开 / Finder 定位。

---

## 在 DSH 中如何安装并由 Agent 完成全部配置

只需两步（仓库接入后，后续**全部配置都在 DSH 对话框里完成**）：

1. 在本地终端把插件接入 DSH（`npm install` 会自动检测并配置跨平台 macOS Apple Silicon / Windows 10+ 的 Python + PyMuPDF PDF 解析环境，也可随时用 `npm run doctor` 自检）：
   ```bash
   git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
   cd advisor-memory-engine
   npm install && npm run install:integration
   ```
2. 重载 DSH 后，直接在 DSH 对话框对 Agent 说：
   > “查一下你现在有哪些可选的审稿领域包和锚点；我是做 `[方向]` 的，只保留不加载示例论文的配置，帮我选好需要的锚点并准备环境；然后帮我扫描 `[历史审稿文件夹路径]` 里的历史批注文件并自动导入成候选规则。”

Agent 会自动串联调用 `advisor_list_packs` → `advisor_install_pack` → `advisor_discover_history` → `advisor_ingest_pdf` 完成整套冷启动配置。

---

## 已注册的 9 个 DSH Agent 工具

| 工具名称 | 作用 |
|---|---|
| `advisor_list_packs` | 列出可选领域包、每条判据/锚点目录及记忆库与 Python 环境状态 |
| `advisor_install_pack` | 实时安装领域包、按 ID/关键词子集引入闭合锚点、清空示例论文或初始化空库与 Python 环境 |
| `advisor_discover_history` | 离线递归扫描历史文件夹，自动筛选含批注 PDF 与历史审稿文本 |
| `advisor_ingest_pdf` | 对单文件、目录或 `inputPaths` 自动筛选结果抽取个人审稿规则提案 |
| `advisor_audit_pdf` | 审前确定性自检（跨页重图、微小矢量字号、多子图密度、章节篇幅失衡） |
| `advisor_recall` | 离线双语 BM25 / 语义混合召回匹配当前稿件的 Top-K 活跃判据（支持 `topK`）与对比锚点 |
| `advisor_propose` | 从纯文本审稿信或实时对话反馈提炼演化提案 |
| `advisor_decide_proposal` | 批准或驳回待审提案 |
| `advisor_export_pdf` | 导出统一导师样式（`Advisor`）的原生批注 PDF |

---

## 测试

```bash
npm test                                                                   # 运行全部 Node 引擎、Agent 工具与工作区测试
pdf-ingestor/.venv/bin/python -m unittest discover -s pdf-ingestor/tests -v  # 运行 Python PDF 解析/笔迹聚类/审计测试
npm run viewer                                                             # 可选：独立启动本地预览服务 (4173)
```

---

## 开源协议与致谢

基于 [MIT License](LICENSE) 开源。底层图谱存储、向量检索与 Cordis 集成框架衍生并改进自 [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph)。
