# Changelog

## 1.8.3 · Edition 14 初稿审查与同稿重读

- 在滑块最左端单独审查引言的研究动机、论证、段落组织和贡献。核验通过且原句和位置可定位时，给出分段、衔接或移句建议。
- 同一篇未修改稿件重读时，优先保留本轮再次发现的核心科学问题。满足证据条件的历史待审质疑标为“上轮待核”。不继承已批准、拒绝或人工改写的建议，不跨稿传递。升级后首次审稿建立记录。
- 改善训练与评测划分、独立测量基准与统计口径的筛选。对缺少图像证据且行列重叠的表格比例矛盾暂缓提出。图中可见点与统计量有差异时，请核对样本范围。
- 包含此前本地版的五档审稿侧重、实时进度、取消审稿及原文定位连线。每篇首轮最多 12 条 AI 候选，导师逐条审批后方可导出。保留既有档案路径和项目设置。

## 1.8.1 · 本地审稿进度与取消

- 增加从初稿修正到成型稿学术审查的五档调节，作用于顺序首读、问题发现和候选筛选。
- 恢复待审意见与 PDF 原文之间的定位和连线。核验过程移至列表底部，导航标记不写入原稿。
- 显示并行审稿阶段、已用时间、调用明细、实际 Token 回执覆盖数和最近的重试原因。
- 在同一次 DSH 运行中支持重新打开任务、逐稿取消和防重复提交。取消后不写入本轮候选，原有导师审核记录不变。
- 保留原来的同步审稿接口和每篇首轮最多 12 条候选的逐条审核流程。

## 1.8.0 (2026-12-21) · Edition 14 导师审核版

- 新稿默认选出最多 12 条不同的 AI 建议，导师逐条审批。已有批注和导师改写继续保留。审稿后可从工作区后备恢复待审项，包括超额的保护项。未恢复项不导出、不学习。
- 引入独立科学阅读和修改收益复核，保留顺序首读、全文核验、双模型图表审查及本地 Paper Linter。新增核验可能增加模型用量。
- 仅经批准并显式授权优先排序的项目偏好可以影响选取。跨轮自动匹配、学术要求自动合并和主动个性化生成未启用。
- 修复不完整裁决的定向重试和全文发现响应被服务端截断时的恢复。多次失败保留旧批注。
- 升级不会自动清理工作区。保留原档案路径、项目范围与模型配置。请用 `npm run doctor` 核对 Python 环境，必要时用 `npm run setup:advisor -- --skip-seed --setup-python`。原稿仅在获得授权后发送给所选模型服务。请逐条核查证据，审批结束后再导出副本。

## 1.7.0 (2026-12-18) · Edition 14 第七阶段

- 本地 Paper Linter 单独检查图内字号、图片有效 DPI、越界与位图重复放置。格式策略独立审批，学术复核保留图表含义、跨章复用与统计口径。
- 按导师与项目隔离纠偏、同稿跟踪、跨稿偏好及撤销。追加案例保留原判据。个人记忆仅复核已有候选。
- 增加多处证据核验、子问题拆分及 A 至 E 五种首轮排序。所有候选仍需导师逐条审核。
- 修复图表复核任务标识、结构化分组和公式转义解析。表格数值、数学上标、图表分组及跨章逻辑仍可能出现误报或遗漏，请对照原稿核查。
- 升级保留原档案。仅在需要项目隔离时同时指定 mentorId 和 projectId。安装包附带 Rust 源码及锁文件，可执行 `npm run build:rust`。未构建时使用 JS 回退。PDF 测量沿用 PyMuPDF，位图估算可选本地 Tesseract。

## 1.6.0 (2026-12-15) · Edition 13

- 开篇按论文顺序阅读，独立保留读者疑问，再用全文核实依据。加入三层写作记忆和放行案例。
- 按修改目的合并意见，区分信息传递、比较目标、适用范围和实验条件。已明确只用于评测的信号不再重复追问其控制用途。
- 增加分章审阅、跨章图示复用检查、子图组织和可读性检查。双模型可质询物理假设、替代方案和图表统计口径。
- **导师逐条审核**　新建议全部待审，模型分歧和证据不足单独标记。修改后需重新批准。审核完成后才可单独导出获批意见和已保存的手工批注。记忆提案另行审批。
- 离线审核页支持按修改目的筛选、同段建议对照、节选页码映射和审核记录导入导出。进度默认仅保留在当前页面。
- **升级提示**　默认启用 `purposeReview`。章节与图表复核可能增加请求和 Token 消耗。请确认所有模型服务均获授权接收论文和图像。设置 `purposeReview: false` 可关闭 Edition 13 新增检查。仅使用单模型文字审稿时同时设置 `peerModel: ''` 和 `visualReview: false`。详见[审阅说明](docs/writing-review.md)。

## 1.5.0 (2026-12-14) · Edition 8

- 审稿工作区按完整稿件发现科学问题，逐项检查正文、表格、图题和跨页证据。未核实候选与正式意见分开展示。
- 增加双模型多模态审稿、图表局部放大、线性与对数坐标标定、分布重建和统计样本范围复核。Viewer 可查看图版、模型分歧和修改依据。
- 分开核对仿真与真机、控制器指令与测量值、目标与保护阈值，以及训练、验证和评测数据。跨批次合并保留独立子问题。
- 修复提案批准写入中断后，未完成的判据可能提前进入召回的问题。
- 新增可选的 `robotics-embodied-ai-global` 领域包，包含 4 条立场、21 条判据和 60 个锚点。
- **升级前检查模型配置**　工作区默认 `visualReview: true`，`peerModel: 'auto'` 会为指定的两款 Flash 模型自动配对。审稿可多次向配置的服务商发送全文、图版及相关材料。需要单模型纯文字审稿时，设置 `peerModel: ''` 和 `visualReview: false`。详见 [配置说明](README.md)。

## 1.4.1 (2026-12-11)

- **全学科 6 大科研领域包升级至 `v2.1.0` 高特异度精炼版**：
  - 剔除跨学科泛化套话，强制覆盖各方向核心技术失效机制：[`robotics-embodied-ai`](packs/robotics-embodied-ai/pack.json)（124 节点 / 102 边 / 22 判据 / 79 锚点）、[`llm-reasoning`](packs/llm-reasoning/pack.json)（115 / 94 / 22 / 69）、[`vision-multimodal`](packs/vision-multimodal/pack.json)（108 / 84 / 21 / 63）、[`ai-systems-kernels`](packs/ai-systems-kernels/pack.json)（113 / 90 / 20 / 69）、[`generative-world-models`](packs/generative-world-models/pack.json)（118 / 94 / 20 / 74）、[`theory-interpretability`](packs/theory-interpretability/pack.json)（121 / 98 / 22 / 76），合计 **699 节点、562 条边、127 条高特异度判据、430 个对比锚点**（`0` `MUST_BLOCK`、`0` 留出集泄漏）。
- **零依赖双语 BM25 Top-K 检索引擎（`reviewTopK: 6`）与多包合并防冲突**：
  - `engine/src/retrieve.js` 新增中英双语（ASCII 词元 + 中文 2-gram）BM25 判据排序与语义混合打分，永远置顶保留导师私有的 `MUST_BLOCK` 红线；默认按 `reviewTopK: 6` 为当前稿件精准路由最相关判据（`advisor_recall` 也支持按次传 `topK` 覆盖）。
  - `engine/src/packs.js` 修复多包同库合并时的跨包 ID 碰撞问题，支持无损叠加多个领域包且保持单包重装幂等。

## 1.4.0 (2026-12-10)

- **全学科 6 大科研领域记忆包齐发（`v2.0.0` 多会议 + 拒稿平衡 + Pre-AI 蒸馏口径）**：
  - 全量合入 6 个学科领域包：[`robotics-embodied-ai`](packs/robotics-embodied-ai/pack.json)（124 节点 / 107 边）、[`llm-reasoning`](packs/llm-reasoning/pack.json)（117 节点 / 99 边）、[`vision-multimodal`](packs/vision-multimodal/pack.json)（118 节点 / 99 边）、[`ai-systems-kernels`](packs/ai-systems-kernels/pack.json)（119 节点 / 99 边）、[`generative-world-models`](packs/generative-world-models/pack.json)（117 节点 / 101 边）、[`theory-interpretability`](packs/theory-interpretability/pack.json)（115 节点 / 98 边）
  - 合计 **710 节点、603 条边、143 条正交审稿判据、426 个论文对比锚点**，严格保持 `0` 留出集泄漏、`0` 孤儿边、`0` 硬性 `MUST_BLOCK`
  - 同步更新 `packs/registry.json` 与 `packs/README.md`，支持 `advisor_list_packs` / `advisor_install_pack` 按学科与关键词子图组合安装
- **DSH 插件市场与 npm 生态就绪**：
  - 在 `package.json` 补齐首位核心抓取关键词 `"dsh-plugin"`，适配 `dsh-plugin-shop`、`dsh-plugin-market`、`dsh-update-center`、`dshseek.com` 与 `dsh-plugin-audit` 自动索引及版本更新检测

## 1.3.2 (2026-12-08)

- **彻底移除默认内置测试论文（空队列开局 + 升级清理）**：
  - `ReviewWorkspace` 默认 `seed = false`：所有新装导师工作区首次打开即为完全干净的空队列 `[]`，不再默认塞入 10 篇内置测试示例论文
  - `npm install` (`postinstall`) 与 `setup-advisor.mjs --clear-demo` 会自动清理旧版本遗留的未修改示例论文，100% 保留真实上传的 PDF
- **全维度 PDF 格式兼容加固（`workspace_pdf.py` + `figure_audit.py` + `review_workspace.js`）**：
  - 修复 **旋转页面**（90/180/270°）对 `get_text("blocks")` 二次施加 `rotation_matrix` 导致文字块消失的 Bug，以及 **非零原点 `CropBox`/`MediaBox`** 未减原点导致坐标越界保存报 `Invalid annotation` 的 Bug
  - 增加双栏阅读顺序重排、**加密密码 PDF 显式提示**、导出时清理 Owner 权限锁（`PDF_ENCRYPT_NONE`）、**连字符断词高亮回退**与滑窗匹配
  - `renderPdfPage` 增加 **最长边 `<= 2400px` 钳位保护**，防止 A0 大海报/超高分图 OOM 或渲染超时；`figure_audit.py` 放宽大图像素熔断并支持中文书签/图注过滤（`摘要/目录/参考文献/致谢`）
  - 新增 **纯扫描件 / 字体乱码 CMap / Portfolio-XFA** 检测（`textWarning` 黄色提醒栏），并支持 **中文 2-gram 离线分词**

## 1.3.1 (2026-12-08)

- **跨平台 PDF/Python 环境自动探测、校验与安装自愈（macOS Apple Silicon + Windows 10/11）**：
  - 新增 `engine/src/python_env.js`：显式扩展 macOS Homebrew（`/opt/homebrew/bin`）与 Windows 10/11 标准 Python / `uv` / Conda `PATH`，强制注入 `PYTHONUTF8=1`，真实探测 `import pymupdf` 与 `import PIL`（过滤 Windows Store 假桩与缺少依赖的半成品 `.venv`，避免误报 `pythonReady: true`）；支持持久目录 `~/.dsh/advisor-memory/.venv`
  - 新增 `npm run doctor`（`setup-advisor.mjs --doctor`）与 `npm install` 时自动执行的 `postinstall` 依赖自检与 `.venv` 配置；`dsh/host.mjs` 启动时未就绪会打印明确 OS 修复建议
- **移除上传体积限制 & 流式导入**：
  - 移除 `MAX_PDF_BYTES`（256 MB）与 `MAX_JSON_BYTES`（64 MB）硬限制；`POST /advisor-memory/papers` 对二进制 `application/pdf` 采用流式落盘（`sourceFile`），支持超大 PDF 导入而无内存膨胀
- **PDF 解析自愈、前端报错透传与 `test1208.pdf` 实测缺陷修复**：
  - `ReviewWorkspace.ensureParsed(id)` 在点击论文或渲染页面时自动重解析此前失败的 `PDF preview unavailable` 论文；`viewer/pdf-review.js` 与 `viewer/app.js` 展示真实后端报错并提供 `Retry Render` 按钮
  - 修复双行无元数据 PDF 标题换行符污染 `firstAuthor` 与导出文件名的问题；增强参考文献续页（`[n] Author... (YYYY)`）识别以避免正文审阅误挂到参考文献页
  - 新增 Windows 10+ `open` / `explorer /select` 导出定位支持

## 1.2.1 (2026-11-03)

- **修复 viewer 首屏空白**：`boot()` 原以 IIFE 在脚本中段立即执行，同步走到的
  `init()`/`rebuild()` 触及尚未声明的 `byId`/`simNodes`（TDZ），`<script src="graph-data.js">`
  路径必崩（拖入文件与 fetch json 路径因异步不受影响）。改为函数声明 + 脚本末尾调用
- 修复 `fitView()` 引用从未赋值的 `visNodes`（实际数据在 `simNodes`），自适应视图此前永远空转
- 附无头验证 harness（内存 DOM 桩 + vm 跑页面脚本 + 泵力导向帧），修前复现 TDZ alert、
  修后 25 节点/23 边全量渲染 PASS

## 1.2.0 (2026-11-03)

- **QQ 内管理指令**：`记住：…` / `不许忘：…`（钉住）、`忘掉 …`（删除）、`我的记忆`、
  `记忆统计`、`整理记忆`——桥接层直接应答，不消耗模型回合；指令动词须带标点/空白
  分隔才拦截（普通句子照常进对话）；虚构场景回合整体跳过（防剧情污染）
- **摘要层**：`summarize()` 按实体归纳长期主题（`nodeType='summary'`，幂等改写、
  打向量、参与检索、`summarized_by` 边）；hub 每日定时 maintain + summarize
- 安装器逐补丁 marker 幂等化：旧版本安装（v1.0/v1.1）升级时只补缺的挂钩（实测升级
  路径 7 项跳过 + 1 项补齐）；场景回合闸门同步覆盖命令拦截
- 引擎新增 `addCustomEvent` / `forgetByText` / `summarize`；viewer 支持摘要节点类型
- 引擎测试 130 项（+6）

## 1.1.0 (2026-11-03)

- 新增记忆图谱可视化：`viewer/index.html` 单文件零依赖面板（三类节点 / 力导向 /
  时间筛选 / 搜索 / 节点详情 / 缩放拖拽），双击即用
- 新增导出器 `engine/tools/export_graph.js`：单库或 `--all` 合并多 chat 库 →
  `graph-data.js` / `graph-data.json`，数据契约公开，任何语言都能喂
- `npm run graph` 快捷脚本

## 1.0.0 (2026-11-03)

首个公开版本。

- 零依赖记忆引擎：四阶段抽取（事实/概念/实体关系/事件关系）、向量+图混合检索、
  30 天半衰期衰减、事件去重合并、JSONL 追加存储（墓碑+压实）
- dsh-onebot-qq 集成安装器：锚点补丁（0.9.x 验证）、幂等、备份、卸载
- 桥接层：回合前召回注入、session 事件层完整回复捕获（生成处、message.id 去重、
  completed 才入库）、虚构场景回合隔离、停机冲刷
- 工具：check_embedding.js（维度/中文塌缩/区分度自检）、离线 provider、HTTP 侧车
- 124 项零依赖测试
