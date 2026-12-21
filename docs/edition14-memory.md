# Edition 14 第七阶段 · 本地格式检查、候选优先级与逐项纠偏

这版保留 Edition 13 的通用审稿，加入本地项目档案。**批准一条批注只决定本稿是否可以导出。** 关联案例、跨稿采用偏好、允许指定模型读取抽象提醒，各有独立的记录。模型不能批准项目偏好，也不能自动把返修问题标为已解决。

## 接入范围

- 工作台修复默认生效。已有判据补例走 `append`，只增加案例和关联。判据正文、触发及放行条件、级别、写作映射和旧实证保持原状。明确改版使用 `revise`。底层旧 API 仍兼容用带目标的 `adopt` 表示改版，新调用请使用明确的操作名。
- 项目记忆需要在可信宿主同时指定 `mentorId` 和 `projectId`。两者都省略时继续使用旧档案。只填一项、身份解包失败或找不到指定的公共包会拒绝打开。旧数据不会根据标题或会话名自动迁移。启动新项目后看到空工作台是正常的。
- 一个 Cordis 实例绑定一个导师和项目。可以通过插件配置选择只读 `publicPack`，例如 `robotics-embodied-ai-global`。留空时沿用通用知识和独立审稿。项目审稿不会自动读取旧图谱、聊天提案、其他项目和其他导师的数据。普通对话也不会自动读取工作台纠偏。
- 同一档案下各项目使用 `projects/<导师与项目的组合散列>/`。权限边界是可信的本地主机进程和目录权限。不要向不受信任的用户开放本地文件或管理命令。这个设计没有提供操作系统账户之间的认证。
- 不需要安装 npm 原生扩展。`npm run build:rust` 构建回放器和可选的原有检索器。项目回放优先使用本机 `advisor-memory`，不可用时按相同条件在 JS 中计算。授权回放只使用身份和关系元数据。同机 `advisor-trial` 通过标准输入接收本轮可见文本与待核引文，`advisor-table` 核对表格几何及结构化数值。两个程序均有 JS 回退。原来的 `rustRank` 开关只控制词法检索。

## 操作一次纠偏

以下是项目后端 API 用法，须在仓库根目录使用 ESM，示例不会修改全局配置。假定工作台已有一篇完成逐条审核的论文，导师把“补做闭环实验”改为“请在引言说明估计量怎样改变动作”。实际 ID 取自工作台，引用的块和原文必须来自对应版本。

```js
import workspace from './engine/src/review_workspace.js'
const ws = workspace.ReviewWorkspace.open('/absolute/path/to/archive', {
  mentorId: 'teacher-01', projectId: 'hands', publicPack: 'robotics-embodied-ai-global'
})
const paper = ws.get(paperId)
const writing = {
  task: 'writing', trigger: '引言以感知结果支持控制收益',
  attention: '检查读者能否理解估计量怎样影响动作',
  pass: '已经说明感知和动作之间的联系', exception: '只报告估计精度'
}
const issues = ws.recordCorrection(paper.id, {
  annotationId, baseUpdatedAt: paper.updatedAt,
  issues: [
    {key: 'fact', outcome: 'resolved', reason: '控制接口在方法章已交代',
     evidence: [{ref: 'p3#2', quote: 'adjusts grip pressure'}]},
    {key: 'opening', outcome: 'open', ...writing},
    {key: 'experiment', outcome: 'dismissed', reason: '本轮不要求补测'}
  ]
})
ws.finalizeReview(paper.id)
const proposal = ws.proposePreference(paper.id, issues[1].id, {...writing, stage: 'draft'})
```

1. 工作台的 `saveAnnotations` 在导师接受、改写后重新确认、拒绝、保存手工意见或撤回决定时留档。日志关联批注、原建议、最终文本、原稿锚点、轮次及时间。拒绝理由可以留空。未拆分的已采纳意见默认仅供同稿本地复核。单纯拒绝不会生成放行案例。
2. `recordCorrection` 一次提交同一条决定下的全部问题，每项有唯一的 `key`。可在结稿前或后补录。未确定的结论用 `unknown`。重复提交相同内容可安全重试，冲突会报错。被改写失效的旧决定不会再被拿来跟踪返修。
3. `finalizeReview` 仍要求每条批注已处理。若有明确判据和摘录，会生成独立的项目补例草案。`ws.listCases()` 可查看来源。`ws.decideCase(caseId, relation)` 接收 `TRIGGERS_BLOCK`、`SATISFIES_PASS`、`IGNORED_WHEN` 或 `reject`。审批只确认本地关联。旧稿原文不会进入公共包或下一稿的模型输入。
4. `proposePreference` 需要已结稿且仍有效的纠偏。草案不参与审稿。`stage` 匹配具体稿件阶段，显式 `*` 表示任意阶段。`task` 取 `writing` 或 `science`。每条提案 ID 标识一个不可变版本。修改范围应重新提案，必要时撤销旧项。可以给新的人工操作指定独立的 `operationId`。
5. 拒绝用 `ws.rejectPreference(proposal.id, {reason})`。仅允许本地复用用 `ws.approvePreference(proposal.id)`。只有另行同意外发时，才在批准时传入 `{allowModel:true, model:'提供商标识/模型标识'}`。相同提案无法二次批准来扩大权限。**导师应核对抽象字段本身不含私人原文。** 程序仅向指定主模型传送这些字段、提醒 ID、任务类别及本稿相应材料，不转发来源评语、理由和旧稿附件。
6. 同稿返修用 `ws.importPdf({buffer, previousPaperId:paper.id})`。父版本必须已结稿。HTTP 的 `POST /advisor-memory/papers` 支持 JSON 字段，二进制上传可用同名查询参数。新稿默认 `draft`，返修默认 `revision`。同名且没有父 ID 的稿件相互独立。纯文本输入可用 `ws.importText({title, pages:[['Introduction','...'],['Methods','...']]})`。
7. `ws.reviewMemory(nextId)` 在本地返回当前分支的待复核问题和适用的跨稿偏好。同一谱系不重复使用本稿衍生的项目偏好。若要由指定模型复核返修问题，应在第 2 步只对相应的 `open` 项填写完整抽象字段及 `allowModel` 和 `model`。返修和跨稿授权互不继承。导师核对修改后调用 `ws.resolveFollowup(nextId, issueId, {ref, quote, reason})`，引用必须匹配该版原文。只关闭这条分支上的这个问题。
8. `runAutoReview` 先独立运行通用首读、科学审稿和多模态核验，个人记忆只复核已有问题。单独复核用 `await ws.recheckReview(paperId, {callLlm,baseUpdatedAt})`，只接受待审核稿。跳过人工意见、已裁决和已编辑文字。旧版个人批注不会作为模型的文字输入。无模型时仍能复核本地已批准的 L2 案例。
9. 查看 `ws.reviewPlan(paperId)`，按当前权限重新筛选已保存的结果。每个成员都绑定原批注 ID。`requiredDecisions` 按待审 AI 批注逐条计数。历史字号类批注仍需处理，纯格式偏好从当前学术召回中排除。`reviewCoverage.memory` 和 `ws.history(paperId)` 记录历史快照，不能代替实时授权。单独复核不会改变批注文字、顺序、审批状态、数量或 PDF。
10. `ws.revokePreference(proposal.id, {reason})` 撤销对应版本。之后的请求、自动重试和迟到结果均复核授权。撤销后尚未批准的独有建议须拒绝或重跑。已经批准的独有建议再次导出前需独立复核，可调用 `ws.reconfirmAnnotation(paperId, annotationId, {reason})`。通用审稿已有的意见以及其他独立来源继续有效。撤销保留原稿记录，不能收回已导出的文件和已外发的请求。

## 如何保留已经解答的质疑

单纯拒绝、未提及或模型回复 `pass` 都不会自动生成放行记忆。若导师拒绝了一条已有 AI 意见，并明确判断问题已在论文中解决，可逐步调用以下接口。结稿前仍要处理所有其他批注。

```js
const [issue] = ws.recordCorrection(paperId, {
  annotationId,
  issues: [{key:'split-unit', outcome:'resolved', reason:'正文已说明独立划分单位',
    evidence:[{ref:'p4#12', quote:verifiedText}]}]
})
ws.finalizeReview(paperId)
const draft = ws.proposeRelease(paperId, issue.id, 'SATISFIES_PASS')
// 导师独立复核提案后才调用
ws.decideCase(draft.id, {relation:'SATISFIES_PASS', task:'science', stage:'revision'})
```

- 明确的范围豁免使用 `dismissed` 和 `IGNORED_WHEN`。两类提案都要求理由、原文和有效的拒绝记录。`ws.decideCase(draft.id,'revoke')` 撤回已批准的关联。历史记录保留。
- 有版本指纹的案例按项目、当前有效判据版本、任务、阶段和可选的精确 `purpose` 筛选。无判据的拒绝案例只在原稿后续返修中按唯一原文和相同修改目的匹配，跨稿不生效。旧式字符串审批按原任务匹配任意阶段。
- 本地命中只显示关联 ID。可通过 `listCases()` 与 `history()` 回查原证据。正反案例可同时列出，当前稿必须独立核对。只有活跃、授权给同一模型的抽象检查项才能进入提示词。匹配标记 `linked` 表示存在本地绑定，`preference` 表示按通用偏好归类。
- 写作复核只使用该阶段可见的引言前缀，`writingReview=false` 停止写作模型复核。科学复核使用当前稿件可见文本。连续引文可跨同页相邻文本块，回存原文和全部 `refs`。错误起点、缺块、跨页和数字改写不能通过。
- `support` 表示保留质疑有依据。`pass` 和 `exception` 都需要导师判断。`reference` 只提醒有可比案例。`unknown` 保留待核。`MUST_BLOCK`、带图像证据或冲突的意见及表格意见不接受纯文字放行。模型停用、回答缺失和失败不会删掉原建议。
- 表格检查针对明确陈述列名、阈值、单位和百分比的英文句式。只向视觉模型发送所需页面和中性读表要求，再用本页 PDF 列头、行标签和坐标核实。数值前提冲突标记 `contradicted`，仅数值相符标记 `consistent`。未解析的表格、分母及总体问题仍由导师判断。程序调用方可以用 `tables:[{page,text}]` 提供已有独立转录，HTTP 请求不能注入转录或模型授权。
- 项目模式的同源接口为 `POST /advisor-memory/paper/recheck`（请求体含 `id`、可选 `baseUpdatedAt`）和 `GET /advisor-memory/paper/review-plan?id=…`。不传项目或模型选择，后端从可信配置读取。撤权、版本变化或稿件并发更新会中止相关提交。

## 第四阶段的复核边界

导师仍然决定每条意见。个性化流程不生成新意见，不覆盖原文，不因为历史案例命中而解除本稿问题。已有两种后端调用方式。

### 按授权使用模型复核

沿用 `runAutoReview` 或 `recheckReview`。只有获授权的主模型能读取抽象偏好、当前可见正文与未编辑的待审 AI 意见。接入前要确保项目已允许这些材料发给所选提供商。首读批注若带有后文依据，跳过该次首读复核。历史个人建议的文字、导师手写和改写意见均不作为请求正文。

- 原引文及其 `refs` 独立保留，补全句子放在 `context` 中。只允许同页连续可见原文，不能补入未开放的后文。多处核对可以引用不同页，每处要独立定位。
- 复核先把明确可拆的请求列在 `parts`，未拆开的并列要求仍须全部满足。每一项都需给出证据和适用范围。`pass` 和 `exception` 还需一次独立读取。该请求只看原问题、批准条件及当前证据，不含上次结论。两次读取使用同一获授权模型，不能视为跨模型独立验证。
- 缺项、来源重复、同一句切成多块、引用不可见、对象不一致、判定冲突或第二次读取失败均不能放行。涉及表格、图像证据、同伴复核警告及关键阻塞时继续保护原建议。旧版缺少两读证据的放行在当前清单中按参考处理。
- 本地对 AI 自动粗标签做细分。例如 `alternative` 可以区分为 `estimator-choice` 与 `controller-choice`。手工明确目的优先。出现多个目标或线索不足时放弃单一分类。判据版本、任务、阶段、同稿分支和撤销仍然独立校验。细分只供 L2 检索，不会重写原批注的 `purpose`。

### 在本地复核干净稿索引

如果只允许模型看到干净稿，可以在可信调用端用干净稿的文本块建立索引，再将结果作为 `sourceIndex` 交给后端。索引可以重复使用。该入口不从 HTTP 接受索引、授权或模型参数。

```js
import indexModule from './engine/src/mentor_index.js'
import inquiry from './engine/src/review_inquiry.js'
const visible = inquiry.textMap(ws.get(paperId).pages)
// 构建时绑定哈希和模型返回的各组文本块地址，复用时不要覆盖原哈希
const sourceIndex = {hash:indexModule.sourceHash(visible), facts}
const reviewed = await ws.recheckReview(paperId, {sourceIndex, callLlm})
```

`facts` 是数组，每项含 `refs`，例如 `["p2#1","p4#7"]`。保留可信调用端的模型身份，用于检查项目授权。提供索引时禁用本次复核的模型和图片请求，未授权的模型偏好仍不生效。论文的哈希匹配只保证版本一致，调用端仍需保护索引本身。索引中的自然语言摘要不用于取证。缺块、越界或版本不符的索引不能成为证据。索引模式的文稿级查询限科学任务，写作仍受阅读阶段限制。

`reviewCoverage.memory[].index` 中的 `checks` 和 `cueCoverage` 仅表示是否找到了相应检索线索。例如分母、逐条件分配和条件的交叉分配各自取证。`complete` 也只产生 `reference`，语义充分性为 `unconfirmed`，不进入自动放行。纯本地审批和偏好撤销不需要重新上传论文。首次建索引需要另计模型消耗。

`npm run build:rust` 同时构建上下文边界、目的识别与证据覆盖检查程序。可用 `rustMemory:'required'` 强制使用 Rust，默认保留 JS 等价回退。原文拼接、证据地址验证、授权检查和缺项降级仍由工作台负责。所有临时原生任务经本地标准输入输出交互。

## 第五阶段的逐项复核

在已经绑定导师和项目的工作区中，调用 `ws.indexIssues(paperId)` 单独建索引。它只读本稿待审且未经改写的 AI 意见，跳过没有可靠定位的意见、写作首读、视觉、纯个人建议等。支持 `science`、`quantitative` 和 `reproducibility`。未进入索引的批注仍按原流程处理。也可以调用 `await ws.recheckReview(paperId,{issueIndex:true})` 同时重做本地复核。它默认用本地地址索引，不发模型请求。需要保留原复核记录时只调用 `indexIssues`。

同一版本的文本块散列、批注与锚点指纹和算法版本共同决定复用。正文改变后整稿重建，批注变动只重算受影响的请求。首次构建时 `advisor-parts` 根据动作和对象分组，`advisor-search` 用倒排索引与 BM25 计算候选。JS 负责识别词和单位、细分共享条件、核对原文、审批和撤销。缺少 Rust 程序时有 JS 回退。使用 `rustMemory:'required'` 可要求原生程序可用。下列操作都在本地运行。

```js
const { built, reused } = ws.indexIssues(paperId)
const plan = ws.reviewPlan(paperId)
const member = plan.units.flatMap(u => u.members).find(m => m.annotationId === annotationId)
// key 取自 member.issues，ref 和 quote 由导师在当前稿核对。
const draft = ws.proposeIssue(paperId, {
  annotationId, key, outcome: 'resolved', reason, evidence: [{ ref, quote }],
  scope: 'revision', baseUpdatedAt: ws.get(paperId).updatedAt
})
// 在导师另行确认后执行，拒绝和撤销分别使用 reject 和 revoke。
ws.decideIssue(paperId, draft.id, 'approve')
```

子项保留原文区间 `text` 和完整语境 `context`。共享一句话的不同对象用 `focus` 标出。`candidates` 是可展开查看的原文位置，`refs` 是本轮判断直接采用的位置。三个 `finding` 值对应以下含义。

| 结果 | 导师看到的含义 |
| --- | --- |
| `answer-candidate` | 有直接回答该对象的候选证据，仍须核实范围 |
| `partial` | 有相关线索，例如作者称样本已留出，不能据此认定没有泄漏 |
| `unverified` | 当前方法未验证答案，不能据此断言论文缺失或要求补实验 |

只有导师批准的本稿子项才有 `mentor.outcome`。可用 `open`、`resolved`、`dismissed`，均需理由，后两者还需要可核对的本稿原文。每次只改一项，拒绝或撤销后可重新提案。审批不会改写父批注，也不替代 `saveAnnotations`。整条意见中仍有未决项时，旧版放行建议在计划中仅作参考。重置或改写父批注后，原子项授权失效。

默认 `revision` 只在已结稿来源的后续同稿分支给出 `references`，同时核对摘录、修改要求、共享语境及前文限定。后续独立问题的增删可保留前面的对应子项。跨稿要明确选择 `project`，要求同项目、不同稿件谱系、相同审稿阶段、固定版本的活跃公共判据、相同原批注和摘录。重复摘录、相互冲突的历史、过期来源或已撤销记录不复用。旧稿结论只是历史参考，新稿仍需单独核验。所有逐项记录仅保留在项目内。

## 第七阶段的本地 Paper Linter

Auto Review 默认并行执行本地检查。当前报告的快照在项目目录 `workspace/paper-lint/<paperId>.json`，论文的 `formatCheck` 仅保存该次运行状态、时间、后端及提示数量。检查失败会标记 `unavailable`，学术审稿仍可进行。设置 `formatReview: false` 可单独计量模型工作。原 PDF、批注、审批记录和模型提示均不写入格式结果。格式提示不参与 A 至 E 排名，也不授权任何人修改稿件。

执行 `npm run build:rust` 构建本机 `paper-linter`。现有 Python/PyMuPDF 环境负责提取 PDF 几何信息。可选的本机 Tesseract 英文数据用于图内位图标签。无 OCR、缺失值或低置信度时应检查 `uncertain`。被识别为图的范围依赖图注和版面，纯扫描页、特殊图注或无可读标签可能漏检。Rust 接收定点测量值和图像分组编号。JS 核对完整结果，缺少程序或版本不符时可回退。严格运行用 `await ws.lintPaper(paperId, {rust:'required'})`。

| 字段 | 默认 | 解释 |
| --- | --- | --- |
| `minFigureFontPt` | 8 | 图内标签字号下界，单位 pt |
| `minCaptionRatio` | 0 | 标签相对图注字号下界，0 关闭 |
| `minImageDpi` | 300 | 放置后两个方向中较低的有效 DPI |
| `overflowTolerancePt` | 0.5 | 允许的页面越界量，单位 pt |
| `checkDuplicates` | true | 同一位图的重复放置，仅供定位 |

默认值仅用于初筛。位图的 `estimated` 为 true，估算值受字体、压缩和识别误差影响。标签和图注坐标使用旋转前页面左上角为原点的 pt，页号从 1 起。`flag` 意味着触发本次策略，仍须人工确认。近似复用图的学术意义、图例与数据的对应关系、单位、统计口径及多面板的论证分工留给 Agent。混合请求优先保留。纯格式识别使用中英文规则，可能误分。

绑定项目后，格式提案单独保存在 `workspace/format-policies.jsonl`。项目内按默认值、`institution`、`venue`、`mentor`、`project`、`paper` 逐字段覆盖，后面的优先，同层按批准顺序。单稿例外只属于当前版本。其他层也仅限当前导师和项目，跨项目不自动继承。只允许上述数值及布尔字段，不能写入正文、自由提示或模型授权。批准后再检查，撤销后可恢复前值。旧报告保留当时策略、来源及输入摘要，策略改变后重新执行检查。

```js
const draft = ws.proposeFormatPolicy(paperId, {
  layer: 'venue', overrides: { minFigureFontPt: 7, minImageDpi: 300 }
})
// 等导师核准后再执行
ws.decideFormatPolicy(paperId, draft.id, 'approve')
const report = await ws.lintPaper(paperId)
```

## 第六阶段的首轮候选筛选

筛选是本地查看操作，按单篇稿件运行。原有 `reviewPlan` 和审批、导出规则继续生效。仅在已绑定导师与项目的工作区使用。没有公开 HTTP、前端或模型调用入口。

```js
const paper = ws.get(paperId)
const view = ws.focusPlan(paperId, { route: 'B', baseUpdatedAt: paper.updatedAt })
const notes = new Map(paper.annotations.map(a => [a.id, a]))
const first = view.priority.map(item => notes.get(item.annotationId))
const later = view.reserve.map(item => notes.get(item.annotationId))
```

| 路线 | 本轮优先查看 |
| --- | --- |
| A（默认） | 按原顺序列出全部待审 AI 意见 |
| B、C、D | 同一排序，每篇分别以 20、10、5 条为目标 |
| E | 自适应。优先列出受保护意见、当前分数达到 61 的意见及若干修改目的的代表项 |

输入只涉及当前待审 AI 意见，手工意见不参与。每个候选在 `priority` 或 `reserve` 中出现一次。两者之和为 `requiredDecisions`。明确的阻塞项、导师正在改写的 AI 意见、视觉冲突、已核验的表格矛盾、当前生效的未决子项与返修追问优先保留。`overflow` 报告固定预算外的保护项数。撤销或修改后重新请求最新计划。传入旧 `baseUpdatedAt` 会拒绝读取过期快照。

`lane` 和 `topic` 表示本次推断的审查方向和主要修改目的。`score` 是当前选择顺序下的相对优先级，不能解释为正确概率。分数使用当前阶段、问题种类、严重性、证据位置、争议及额外工作量等线索，并对尚未覆盖的方向给予一定优先级。已选相似意见会降低后续候选的优先级。同分按原顺序处理。一个图表的代表项无法证明已检查其他图表。争议分数可能压低真正重要的首读问题，使用精简路线时应检查后备中的争议项与具体图号。

首轮关注度不改变批注的接受、拒绝、审批、导出或偏好记录。未入选不会被学习为负反馈。索引缺失时在内存补建，调用本地 `advisor-focus` 的输入只含整数特征和布尔值，上游核验工具仍会读取本地稿件。读取工作区沿用原有初始化和未完成事务恢复机制。未安装 Rust 工具时 JS 可以回退。强制原生测试用 `rustMemory:'required'`。

## 本地导师命令

`node bin/mentor-memory.mjs <操作> < request.json` 从标准输入读取一个对象。必填绝对路径 `dataDir`、`mentorId` 和 `projectId`，操作公共包案例时另传相同的 `publicPack`。命令只操作本地档案，未注册为模型工具。输出可能含私稿，请妥善保管。

| 操作 | 其余输入 |
| --- | --- |
| `papers`、`history`、`cases` | 历史可按 `paperId` 过滤 |
| `paper-lint`、`format-policy` | `paperId`。分别重新检查 PDF 和查看格式策略与提案 |
| `propose-format` | `paperId`、`overrides`、可选 `layer`，默认 `project` |
| `decide-format` | `paperId`、`targetId`、`action`，可用 `approve`、`reject`、`revoke` |
| `recall`、`review-plan` | `paperId` |
| `focus-plan` | `paperId`，可选 `route`（A 至 E）和 `baseUpdatedAt` |
| `index-issues` | `paperId`，可选 `baseUpdatedAt` |
| `propose-issue` | `paperId`、`annotationId`、`key`、`outcome`、`reason`、`evidence`，可选 `scope`、`baseUpdatedAt` |
| `decide-issue` | `paperId`、提案 `targetId`、`action`（`approve`、`reject` 或 `revoke`） |
| `record` | `paperId`、`annotationId`、`issues`，可选 `baseUpdatedAt` |
| `propose-release` | `paperId`、`sourceId`（已记录的纠偏 ID）、`relation` |
| `decide-case` | `targetId`、`relation`，限定范围时再传 `task`、`stage`、可选 `purpose`。撤回用 `revoke` |
| `propose` | `paperId`、`sourceId` 为问题 ID，另传上述完整抽象字段及阶段 |
| `approve`、`reject`、`revoke` | `targetId` 为偏好提案 ID，可选 `reason`。外发授权仅在批准时填写 |
| `resolve` | 返修 `paperId`、待核 `targetId`、`ref`、`quote`、`reason` |
| `reconfirm` | `paperId`、`annotationId`、`reason` |

## 恢复、旧版兼容与验证

事件按顺序写入项目工作区的 `mentor-events.jsonl`，每批以原子替换提交，旧事件保留。工作台先把新状态与待写事件一起保存，重开时按原 ID 补齐中断的写入。日志损坏时停止使用。目前按项目全量回放，成本随本项目历史增长，未验证百万条历史的交互性能。

旧工作台明确可识别的待审补例按 `append` 处理。跨包复用的短编号缺少版本依据时保留待核，已开始提交的旧审批按既有事务恢复。旧 Viewer 仍将带目标的提案统一标为 `SUPERSEDES`，请查看实际 `action`。新项目的独立审批使用上述后端接口。

执行 `npm test` 和 `npm run test:rust`。回归包含真实公开判据包、模拟模型和 Cordis、PDF 导出、独立返修分支、指定模型权限、撤销与中断恢复。测试回答了数据流是否正确，长期个性化收益仍需导师反馈验证。

## v1.8.0 双模型审稿与修改收益

论文按原有流程完成科学审查、顺序阅读和图表互审。具备正文及两个不同模型、且启用修改目的审查时，工作区还会并行启动一次独立科学阅读。该通道只收到本稿内容和章节范围。多章长稿分别核对每章的方法、控制律和实验结论。开启写作审查时，首读只看到开头，另行检查跨章的前置依赖。之后由另一模型基于全文和已有批注核验。给调用函数设置 `callLlm.revisionValue = false` 可关闭新增的独立阅读和修改收益核验，图表的审查标准仍然生效。

- `reviewCoverage.discoveryReview` 保存各通道的有效数量、失败与核验结论。新增候选标记 `discoveryTrack: independent`。它们属于通用审稿意见，不能用作已获导师认可的记忆。
- `reviewCoverage.revisionValue.decisions` 保存每条建议的原文、来源和去留依据。用候选的 `valueReviewId` 关联。已回答的普通问题需要同一块内的逐字引文和相关词核对。图表改动需要结合原图、错误解读和修改效果核验。仅有相似的绘图不能证明数据相同。图表字号等格式仍由本地 Linter 处理。
- `hold` 表示暂缓，仍可从记录找回。核验不完整会标为 `partial`。未经核实的直接改值和可选重排暂缓，未能证实已有完整答案的一般科学问题继续待审。上述记录可能包含论文原文，按稿件资料保管。
- 该步骤发生在导师记忆复核之前，不产生新的个性化批注，也不代替导师审批。额外的全文和图像请求会增加模型用量。跨语言词汇匹配、复合修改要求、未复现的科学问题仍需人工核查。

## v1.8.0 待审数量与后备

新稿默认选出最多 12 条不同的 AI 建议，优先考虑科学结论、证据、可复现性和关键行文逻辑。候选不足不补写。现有工作区不会自动重排。这个限制仅作用于首轮送审，保留全部手工、已批准和导师改写的待审项。手动恢复或保留旧改写时总数可能超过 12。

- 明确阻塞或图像证据冲突的建议也可能超额。请在定稿前检查 `reviewCoverage.candidateBudget.overflowIds`。退至 `candidateReserve` 的建议保留原文、定位与证据，状态为 `deferred`，未获得放行。重审会刷新本轮后备。
- 如需查看后备，可在本地工作区使用 `ws.get(id).candidateReserve`。调用 `ws.restoreCandidate(id, annotationId, {baseUpdatedAt})` 恢复一条为待审。只有恢复后才能审核该条。未恢复项不会进入审批、纠偏或导出。
- 后端 `runAutoReview` 可显式指定 `candidateLimit` 为正整数或 `null`（全量）。Desktop 使用默认值。旧的 A–E 只读排序可用于已送审集合。使用 Rust 排序时执行 `npm run build:rust`，缺少可执行文件时回退到 JS。

## 导师偏好与候选优先级

- 一条已定稿的纠偏可以通过 `proposePreference` 提出跨稿偏好。在提案中显式设置 `prioritize: true`，用正向的 `trigger` 指明要优先查看的问题，任务为 `science` 或 `writing`，并指定适用阶段。审批后，工作区只对同导师、同项目、符合稿件范围的下一次审稿使用。没有该标志的历史偏好不会自动加分。撤销影响后续排序，不会重排导师已在审阅的意见。模型授权独立于本地排序。
- 只有开始和提交时都生效的提案才参与。中英文术语和实词重合是相关性线索，不能识别所有否定、例外、已解决问题和因果关系。避免用负向表述充当优先条件。此处没有训练导师模型。
- 通用排序结合修改目的、证据位置和重复情况。未经全文核验且没有明确修改目的的普通建议，还考虑与稿件和同稿其他建议的术语重合。已有全文核验编号的建议沿用原优先级。在含这类建议的候选池中，个人偏好不能让较低分的意见挤掉较高分的意见。
- 默认保护前八名，偏好最多更换末四名中的两条，不能换走受保护项。Rust 处理排序、重叠惩罚和换入换出，偏好计算只向进程传数值和标记。JS 可独立运行。覆盖记录中的 `candidateBudget.influence` 包含命中数、执行后端及换入换出 ID。优先级决定哪些建议送审，入选后仍按文稿顺序显示。没有新增批注、自动投票或自动反馈学习。
