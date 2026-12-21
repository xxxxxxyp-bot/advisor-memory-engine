# Advisor-Memory-Engine · 导师审稿认知记忆与工作台

**面向 DeepSeek Harness (DSH) 与科研团队的可演化审稿记忆引擎与桌面工作区。**  
核心仓库**零预置私人数据、零 npm 运行时依赖**；安装配置、领域包与锚点筛选、历史批注文件自动发现与导入，**全部可以在 DSH 对话中直接交给 Agent 端到端完成**。

> **[AI Agent 专用架构与操作手册 OnlyForAI.md](OnlyForAI.md)** · **[English README](README.en.md)** · **[Agent 对话式配置剧本](AGENT_INSTALL.md)** · **[可选领域包目录](packs/README.md)** · **[Mac 批注导入器文档](pdf-ingestor/README.md)**

---

## v1.8.3 · Edition 14 初稿审查与同稿重读

- 在滑块最左端单独审查引言的研究动机、论证、段落组织和贡献。核验通过且原句和位置可定位时，给出分段、衔接或移句建议。
- 同一篇未修改稿件重读时，优先保留本轮再次发现的核心科学问题。满足证据条件的历史待审质疑标为“上轮待核”。不继承已批准、拒绝或人工改写的建议，不跨稿传递。升级后首次审稿建立记录。
- 改善训练与评测划分、独立测量基准与统计口径的筛选。对缺少图像证据且行列重叠的表格比例矛盾暂缓提出。图中可见点与统计量有差异时，请核对样本范围。
- 包含此前本地版的五档审稿侧重、实时进度、取消审稿及原文定位连线。每篇首轮最多 12 条 AI 候选，导师逐条审批后方可导出。保留既有档案路径和项目设置。

### 审稿侧重、进度与取消

在论文上方选择本次审稿侧重。滑块从初稿修正、偏重行文、均衡、偏重科学到成型稿学术审查，共五档。初稿优先关注引言与论证衔接，成型稿优先关注研究结论和实验证据。调整只在点击开始审稿或确认重读后生效，不会写入导师偏好。全文核验和重大问题保护始终开启。

点击待审意见可查看原文段落和虚线，切换对照原文可跳转到其他证据。待审标记仅供定位，批准后才能导出。模型核验明细折叠在批注列表末尾。

打开论文可查看实时阶段、耗时、已发起的模型调用、用量回执和最近的重试原因。展开 **Call breakdown** 查看各阶段已返回的调用数，分母代表已发起的请求数，会随审稿继续增长。Token 仅统计收到用量回执的调用，含缓存输入。

离开论文页不影响后台任务。在同一 DSH 进程中重新打开即可继续查看。点击 **Cancel review** 中止本轮并保留此前的批注。已发出的请求仍可能计费。任务状态保存在内存，关闭 DSH 后不能续跑。

### 每篇 12 条候选，导师逐条审核

自动审稿在顺序首读、双模型科学与图表核验之后，按修改收益优先选出最多 12 条新建议。稿件问题少时不补数。保留导师手工、已批准和改写中的批注。后备建议不计作拒绝，不参与记忆学习或 PDF 导出。后备可能含重要问题，审核前可通过[工作区接口](docs/edition14-memory.md)检查并恢复。筛选发生在审稿之后，全文和图像核验仍会消耗模型额度。

升级保留原档案路径、项目范围和模型配置。运行 `npm run doctor` 检查 PDF 环境。需要补装时运行 `npm run setup:advisor -- --skip-seed --setup-python`，不要重置已有档案。第十三至十五阶段的跨轮匹配、原子化及自动关联实验未进入发行包。

### 本地格式检查和学术审稿

Paper Linter 在本地检查图内字号、图像 DPI、页面越界与图像重复。执行 `npm run build:rust` 构建 Rust 工具。格式规范独立审批，检查结果另存为本地报告。图表分组、数据含义、跨章复用、写作与科学证据仍由审稿模型判断。A 至 E 只调整首轮阅读顺序，所有学术候选仍需导师逐条审核。

个人记忆只复核已有 AI 批注，保留原文、原始科学问题和导师逐条裁决。支持连续上下文补全、多处证据核验、修改目的细分、表格百分比复核及经独立审批的项目放行案例。已有判据补例使用 `append`，保留原声明、条件、写作映射和已有实证。项目模式由可信宿主显式绑定 `mentorId` 和 `projectId`。批注审批、案例归属、跨稿偏好和指定模型权限分别记录。同稿返修按版本和问题跟踪，偏好可撤销。详见[后端操作和验证说明](docs/edition14-memory.md)。

## v1.6.0 · Edition 13 按修改目的审阅论文

默认启用 `purposeReview`。分章审阅、图表复核和开放问题复判会增加模型调用量，尤其是长论文。首读分别判断信息传递、逻辑、比较和范围，合并前检查一处修改能否同时解决两个问题。独立副审可用时，PDF 审阅增加物理假设、替代方案和图表组织检查。包含连续或间断章节的稿件支持分章首读和跨章核查。保留原始页码，按图注定位，疑似图示复用时并排比较两页图像。详见[审阅说明](docs/writing-review.md)。

将 `purposeReview` 设为 `false` 可关闭本版新增流程，对照 Edition 12。多章节核查涉及整篇材料，启用不同提供商的副审前须确认其有权接收稿件及图像。

**导师逐条审核**　自动审稿只生成待审建议。两位审稿模型有分歧或引用待核实的建议带有单独提示。点击侧栏卡片可定位原文，导师选择 Approve 或 Reject 后才记录决定。改写后需要重新批准。存在待审项时，工作台和 DSH 工具均禁止导出批注 PDF。完成审核后，可单独导出已批准意见和已保存手工批注，或选择 Finalize & Propose Memory 提交待审批的记忆提案。原稿保持不变。

[离线审核页](docs/writing-review.md#离线审核)支持带页码映射的节选、逐条决定与本地进度文件。无需服务端或模型。

每条引言建议都要说明已有的解释和修改能带来的新信息。相关科学疑问会约束措辞，双模型模式下副审还会独立核对批注的事实前提。待核草稿留在工作台。同时关闭 `purposeReview` 与 `writingGuard` 可对照 Edition 11。

新导师可用空档案直接审第一篇稿。Auto Review 按顺序读开篇、相关工作与贡献，结合 L0 判据及 L2 放行对照决定哪些推理需要补充。只有这些疑问才进入一次全文事实核验，结合 L1 领域标准和 L2 对照案例寻找依据。后文给出解释时，系统仍保留引言读者的判断。展开 **Writing review** 分别检查两种判断。双模型科学审稿与图表核验保持独立。

[试用与数据说明](docs/writing-review.md)介绍 8 条通用判据、[5 组公开修订](docs/writing-evidence.md)、博士生导师反馈实例、[语料统计](docs/writing-corpus-profile.json)和本地反馈计数。批准的写作偏好归入当前档案，复判时相关历史摘录会发给所配置的主模型。不同导师请使用独立档案。

## v1.5.0 · Edition 8 实验范围与控制量

- **从原文定位控制量**　[实验范围](engine/src/experimental_scope.js)和[控制器辨析](engine/src/controller_scope.js)按控制器、平台、量纲和物理角色记录证据。仿真步长、动作周期、实测计算时间分别处理。位移指令、速度限制、目标力、保护阈值、合格标准和实测峰值分开核对。设备明确复用控制律或证据不足时，保留原问题供审阅。
- **独立核对训练数据**　双模型在全文可读且有对应实验线索时，并行检查示范来源和数量、训练与验证如何划分、评测条件是否重叠和各方法是否共用训练数据。[协议检查](engine/src/protocol_review.js)不需要“未见实体”判据。演示数据划分不清只生成复现问题，不据此断言泄漏。跨页引文只接受唯一相邻的页末与页首片段，保存两处原文。
- **分歧与漏删**　[分歧核查](engine/src/protocol_resolution.js)复核答非所问的引文和图表统计范围。[角色核查](engine/src/protocol_roles.js)将评测相机与控制观测区分开，也将固定参数与独立训练次数区分开。模型推测被识别为依据不足时，相关提醒保留原答复与本地解释。[跨批次合并](engine/src/overlap_scope.js)只合并有同一原文和同一问题依据的内容。Viewer 的 **Experimental scope** 面板可展开查看模型答复、原文和改写记录。
- **成本与适用范围**　复用既有双模型配置。触发时会向两个已配置的服务各增加一次完整稿件请求，有分歧或观测角色需要复核时可能再增加全文请求。关闭独立模型后不触发这些请求。新增规则主要覆盖英文机器人论文，遇到不同写法、图像内文字、补充材料或多套同名控制器时仍须人工核实。没有新增 npm 依赖或正文截断。
- **回归**　除下方图版与原文验收外，执行 `node engine/tools/check_gripper_scope.js <edition5.json> <edition7.json> <edition8.json>` 检查夹爪类英文审稿意见中涉及的实验范围和数据划分问题，结果供人工复核。运行 `node engine/tools/replay_gripper_scope.js <edition5.json> <edition7.json> <edition8.json>` 可对相同原稿的三份回归记录复查指定类型的旧批注改写和新稿保留情况。文件由使用者在本地提供。两个工具只读，输入材料不参与新稿审阅。

## Edition 7 图表标定与双模型核验

- **配置与数据去向**　`peerModel: 'auto'` 在 `deepseek-v4.1-flash-1017` 和 `qwen3.8-flash` 间双向配对，其他模型不自动配对。两者均需在 DSH 注册并声明图片能力。`peerModel: ''` 关闭独立模型，`peerProvider: ''` 沿用主模型的服务商。主模型及独立模型在本轮审稿期间固定。独立模型会收到局部图版以及复核所需的完整稿件、审稿请求与相关判据。工作区的 `visualReview: false` 仅关闭图片处理。若只允许单模型文字审稿，需同时关闭独立模型。
- **局部读图**　[图版定位](engine/src/plot_regions.py) 和 [矢量测量](engine/src/plot_geometry.py) 读取 PDF 的原生标记、刻度、图框和有效裁剪区域。可测图版按最高 540 dpi 放大。两个模型先分别读同一张局部图，均看不到另一方答案和矢量测量结果。[坐标标定](engine/src/plot_review.js) 要求至少三个有效刻度，线性与对数拟合有歧义时放弃换算。支持条件明确的 [跨图分布核验](engine/src/plot_distribution.js)，仅在所有阈值一致时显示匹配。
- **可见点与统计范围**　标定程序对可定位的误差散点重算可见点的均方根和最大绝对值。如果差异超出容差、两个模型都识别出相同刻度和印刷值且支持差异方向，还需 [独立全文核查](engine/src/review_crosscheck.js) 确认未解释取样范围，方可生成澄清请求。可见点不代表原始试验记录。没有可用标记的曲线、纯位图、旋转页、无法分离的多子图仍可整页看图，无法获得同等级别的标定。
- **跨批次裁决**　[去重与恢复](engine/src/reconcile_review.js) 保留合并目标、原始证据和独立实验限制。模型合并到自身、形成循环时，按原问题重审。具备原文依据的可疑删项先进入复核，缺失独立模型、来源未证实或存在不可读页时不会自动恢复。可用的独立模型还会对最终意见做 [全文复核](engine/src/review_challenge.js)。Viewer 的图表与同行审计面板记录实际覆盖和降级原因。
- **验证**　运行 `npm test` 和 `PYTHONPATH=pdf-ingestor python3 -m unittest discover -s pdf-ingestor/tests`。已有离线回归产物时，`node engine/tools/check_gripper_multimodal.js <edition7.json> <edition5.json>` 只读验证图表、模型和证据。验收数据与参考答案不参与模型提示或业务判定。

### 逐页视觉审稿与 Edition 5 文字主线

工作区对可解析的原稿 PDF 默认开启 `visualReview`。需要纯文字审稿时，将插件配置中的 `visualReview` 设为 `false`。它独立于对话中的 `reviewMode`。安装时以 [cordis.patch.yml](cordis.patch.yml) 作为示例。审稿模型使用配置中的 `provider` 和 `model`，留空时跟随当前模型。

- **数据流**　Edition 5 的两次科学问题发现、定量检查、全文反证及终审继续处理完整稿件。独立的读图任务使用原始 PDF 逐页渲染的 PNG，请求 180 dpi，沿用工作区长边 2400 像素的渲染保护。并发两页，逐页记录成功、无观察和失败状态。全文没有可读文本的扫描件仍需 OCR。
- **视觉核验**　模型先只读页图，再与完整正文、版面和已有问题比对。新增批注须能定位同页原文，通过二次看图与全文答辩。图题作为地址时，仅接受同页唯一、对象类型和编号一致的图题。疑似估读造成的数值矛盾留给人工核对。图片对既有结论构成反证时提示导师核验。读图错误不会删除独立的科学检查。
- **能力与隐私**　DSH 通过 `prepareCall` 核对图像能力，经 `attachments.admitPromptContent` 传图，图片调用沿用 `taskTimeoutMs`。模型未声明图像输入、附件被移除或流未完整结束时，界面会标记相应缺口。开启后，论文页图会交给配置的模型服务，工作区缓存 PNG，DSH 可能保留附件。图谱和批注不写入图片的 Base64。没有新增 npm 运行时依赖，也没有新增 token 或字符上限。
- **人工审批**　展开 Visual review 可按页核对观察与复核结果。估读、未核实候选和正式意见分开展示。两条意见共用原文时，界面会提示检查是否重复。模型观察会误判坐标、公式下标和装置，尤其需要核对对数轴、子图和校准样本的统计范围。

入口见 [审稿工作区](engine/src/review_workspace.js)、[全文审稿](engine/src/global_review.js)、[视觉审稿](engine/src/visual_review.js) 和 [DSH 宿主](dsh/host.mjs)。离线运行 `npm test` 可验证文字降级、页图传输、证据门控与审批界面。

## 核心特性

1. **DSH 对话驱动的一站式配置（全程交给 Agent）**
   - **`advisor_list_packs`** 可查看 [7 个可选领域包](packs/README.md)、当前记忆库和 Python 环境。新增 `robotics-embodied-ai-global` 全文提取版，保留原有 6 个领域包。全部领域包合计 804 个节点、644 条边、148 条判据、490 个对比锚点，均未预设 `MUST_BLOCK`。
   - **`advisor_install_pack`** 支持多包合并、按 `includeCriteriaIds` 或 `includeKeywords` 导入子图，以及空库初始化和 Python 环境配置。聊天默认使用双语 BM25 排序（`reviewTopK: 6`，保留 `MUST_BLOCK`），设为 `0` 可关闭条数限制。工作区全文审稿读取全部活跃判据，跳过 `IGNORE`。
   - **`advisor_discover_history`**：离线递归扫描用户提供的历史文件夹，自动甄别含批注/手写画笔的 PDF 与配套审稿文本（跳过纯空白 PDF），返回推荐导入列表。
2. **Pre-Agent 历史工作数据无缝冷启动（`advisor_ingest_pdf` + `advisor_propose`）**
   - 直接接收 `advisor_discover_history` 选出的 `inputPaths` 列表，或单个目录/文件；支持 macOS 预览高亮/便签、Apple Pencil / GoodNotes 扁平化笔迹裁切、空白原稿差分（`cleanPdf`）以及历史 `.review.md`/`.review.txt`（`reviewText`）。
   - 所有抽取结果进入 `Proposals` 待审队列，经导师审批才生效，绝不私自篡改图谱。
3. **3D 交互记忆拓扑 + 摩天轮队列 + 丝滑 PDF 审批与统一导出**
   - **总览页**：3D 可旋转缩放记忆星图（未选中不显示文字保持清爽，点击节点高亮连边并展示详情）+ 双列摩天轮悬吊队列（`Waiting for Check` / `To Do` + 演进渐变版本号）。
   - **审批工作区**：左侧支持 macOS 触摸板双指丝滑捏合缩放（GPU 合成 + 定点提交）与连续滚动 PDF 阅览；右键插入黄色人工批注；点击 Marker 或卡片呈现跨栏动态 SVG 连线；AI 蓝卡支持 Approve / Reject / Reset，人工黄卡支持 Save / Remove。
   - **统一导师样式原生 PDF 导出（`advisor_export_pdf`）**：剔除 Rejected，仅将 Accepted + Saved 统一写入为标准黄色高亮与 `Comment` 气泡（作者统一为 `Advisor`，不暴露 AI/人工来源），在 DSH 面板内可直接保存至 `~/Downloads` 并一键用预览打开 / Finder 定位。

---

## 在 DSH 中如何安装并由 Agent 完成全部配置

1. DSH Desktop `0.2.1-rc.2` 的 `desktop` 配置由 Electron 管理。通过 Desktop 的插件管理功能安装或升级 [v1.8.3 发行包](https://github.com/xxxxxxyp-bot/advisor-memory-engine/releases/tag/v1.8.3)。若已通过本地目录链接安装，保留原有链接和配置，更新链接指向的源码并重启。不要用 CLI 改写 Desktop 配置。
   如需从命令行验证，可在单独的测试配置中安装已下载的发行包。若 pnpm 禁止构建脚本，只需为已核实的本插件开启安装脚本，或在包目录执行 `npm run setup:advisor -- --skip-seed --setup-python` 并检查 `npm run doctor`。
   ```bash
   dsh plugin --profile advisor-test add ./advisor-memory-engine-1.8.3.tgz
   ```
   宿主根据 [package.json](package.json) 加载 [Cordis 补丁](cordis.patch.yml)。`npm run install:integration` 仅用于旧版 OneBot 桥接。仅验证源码时直接运行下方测试，无须安装到 Desktop。
2. 重新打开 Desktop，确认“导师审稿记忆”面板可用后，可以在 DSH 对话中提出以下要求。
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
| `advisor_audit_pdf` | 跨页图像复用与章节结构线索。字号及 DPI 另见本地 Paper Linter |
| `advisor_recall` | 离线双语 BM25 / 语义混合召回匹配当前稿件的 Top-K 活跃判据（支持 `topK`）与对比锚点 |
| `advisor_propose` | 从纯文本审稿信或实时对话反馈提炼演化提案 |
| `advisor_decide_proposal` | 批准或驳回待审提案 |
| `advisor_export_pdf` | 导出统一导师样式（`Advisor`）的原生批注 PDF |

---

## 可选 Rust 检索

开启 `criterionFirst` 后可先匹配判据，再取回选中判据的完整证据。本地构建后还可启用 [Rust 倒排索引与 BM25 评分](docs/native-retrieval.md)。两个开关默认均关闭，正常安装无须 Rust 工具链。

## 测试

```bash
npm test                                                                   # 运行全部 Node 引擎、Agent 工具与工作区测试
PYTHONPATH=pdf-ingestor python3 -m unittest discover -s pdf-ingestor/tests -v  # 运行 Python PDF 解析/笔迹聚类/审计测试
npm run viewer                                                             # 可选：独立启动本地预览服务 (4173)
```

---

## 开源协议与致谢

基于 [MIT License](LICENSE) 开源。底层图谱存储、向量检索与 Cordis 集成框架衍生并改进自 [YeStarOne/feiyuos-memory-graph](https://github.com/YeStarOne/feiyuos-memory-graph)。
