# Advisor-Memory-Engine · 导师审稿认知记忆与工作台

**面向 DeepSeek Harness (DSH) 与科研团队的可演化审稿记忆引擎与桌面工作区。**  
核心仓库**零预置私人数据、零 npm 运行时依赖**；领域先验判据以可选模块化的 `packs/` 形式分发，同时内置完整的 **Pre-Agent 历史批注导入通道**，支持像资深导师这样拥有多年历史审稿 PDF 与纯文本记录的用户无缝迁移个人审稿风格。

> **[English README](README.en.md)** · **[Agent 自动安装剧本](AGENT_INSTALL.md)** · **[可选领域包目录](packs/README.md)** · **[Mac 批注导入器文档](pdf-ingestor/README.md)**

---

## 核心特性

1. **纯净核心 + 可选领域包（`packs/`）**
   - 默认安装只初始化干净的空记忆图谱（`--empty`），不强行注入任何领域规则；
   - 按研究方向按需挂载对应领域的预蒸馏正反对比判据包（如 [packs/robotics-embodied-ai](packs/robotics-embodied-ai/pack.json)：包含 20 个概念、4 条核心立场、26 条对比判据与 78 条正反对比锚点，预设 `0` 条硬性 `MUST_BLOCK` 红线）。
2. **Pre-Agent 历史工作数据无缝冷启动**
   - **Mac 批注 PDF 导入（`advisor_ingest_pdf`）**：支持解析 macOS「预览」、PDF Expert、Zotero 留下的高亮/下划线/批注便签/手写画笔，支持 GoodNotes/Notability **扁平化笔迹裁切与对比原稿差分（`cleanPdf`）**，以及**配套历史文本/Markdown 审稿意见（`reviewText`）**。
   - **隔离审批演进**：所有历史习惯抽取后均进入待审队列（`Proposals`），导师确认后才合入个人图谱，绝不擅自污染底层规则。
3. **3D 交互记忆拓扑 + 摩天轮队列 + 丝滑 PDF 审批台**
   - **总览页**：3D 可旋转缩放记忆星图（平时隐藏标签防杂乱，点击节点展示详情与连边）+ 双列摩天轮悬吊队列（`Waiting for Check` / `To Do` + 演进渐变版本号）。
   - **审批工作区**：左侧支持 macOS 触摸板双指丝滑捏合缩放（GPU 合成 + 定点提交）与连续滚动 PDF 阅览；右键正文一键插入黄色人工批注；点击 Marker 或卡片触发跨栏 SVG 连线；AI 蓝卡支持 Accept / Reject / Reset（恢复 AI 原文），人工黄卡支持编辑保存 / 移除。
   - **统一导师样式原生 PDF 导出**：终审确认或单条确认后可一键导出（或通过 `advisor_export_pdf` 工具导出），剔除 Rejected 条目，仅将 Accepted + Saved 批注统一写入为标准黄色高亮与 `Comment` 气泡（作者统一为 `Advisor`，不暴露 AI/人工来源）。

---

## 在 DSH 中由 Agent 一句话安装配置

把仓库地址交给你的 DSH Agent：

> “请参考 https://github.com/xxxxxxyp-bot/advisor-memory-engine 中的 `AGENT_INSTALL.md`，帮我把这个审稿插件装进 DSH；我的研究方向是 `[填写方向，例如具身智能/机器人/完全空白]`，并按需导入我在 `[路径]` 下的历史批注 PDF。”

Agent 会自动读取 [AGENT_INSTALL.md](AGENT_INSTALL.md) 与 [packs/registry.json](packs/registry.json)，完成插件安装、Python PDF 环境构建、领域包选择与历史记录导入。

---

## 手动快速上手

```bash
# 1. 克隆并安装进 DSH 桌面端配置
git clone https://github.com/xxxxxxyp-bot/advisor-memory-engine.git
cd advisor-memory-engine
npm run install:integration

# 2. 查看可用领域包
npm run setup:advisor -- --list-packs

# 3a. 纯净空库启动 + 配置 Python PDF 引擎（推荐其他学科或不加载示例论文）
npm run setup:advisor -- --empty --no-demo --setup-python

# 3b. 或挂载对应领域包 + 配置 Python PDF 引擎
npm run setup:advisor -- --pack robotics-embodied-ai --no-demo --setup-python

# 4. 校验并单独运行本地 Web 预览（端口 4173）
npm test
npm run viewer
```

### 已注册的 6 个 DSH Agent 工具
- `advisor_recall`：按当前稿件语境召回匹配的激活判据与正反对比锚点
- `advisor_audit_pdf`：确定性审前自检（跨页重复图表、`dHash` 近重复、极小矢量字号、高密度多子图、章节篇幅失衡）
- `advisor_ingest_pdf`：导入 Pre-Agent 历史批注 PDF（支持 `cleanPdf` 空白原稿对比与 `reviewText` 配套文本）
- `advisor_propose`：从历史纯文本评审或实时审稿对话提炼新判据/修订提案
- `advisor_decide_proposal`：审批或驳回待审提案
- `advisor_export_pdf`：将审阅确认后的论文导出为统一导师样式的原生批注 PDF

---

## 隐私与安全设计

- **数据隔离**：记忆图谱持久化在本地 `~/.dsh/advisor-memory/`，论文稿件队列独立保存在 `~/.dsh/advisor-memory/workspace/`，互不污染。
- **零泄密开源**：开源仓库不含任何导师个人隐私、未发表学生论文正文或本机路径配置。
- **脱敏模式与同源防护**：批注导入提供 `privacyMode: "redact_excerpts"`（论文名哈希脱敏）；所有 HTTP 路由均强制校验 `sec-fetch-site: same-origin` 与 `no-store`，导出定位仅允许访问 `~/Downloads` 与工作区导出目录。

---

## 测试

```bash
npm test                                                           # 运行全部 155 项 Node 引擎、工具与工作区测试
pdf-ingestor/.venv/bin/python -m unittest discover -s pdf-ingestor/tests -v  # 运行 Python PDF 解析/笔迹聚类/审计测试
```

---

## 开源协议与致谢

本项目基于 [MIT License](LICENSE) 开源。底层图谱存储、向量检索与 Cordis 集成框架衍生并改进自开源项目 [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph)。
