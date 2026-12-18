# Edition 14 第二阶段 · 时间顺序回放

本工具对照同一份基线批注和加用记忆后的批注。它离线计算指标，既不接入导师的生产档案，也不调用模型或自动批准提案。论文、批注、模型收据及标签由本地评测目录分别管理。

## 运行

在仓库根目录执行 `npm run build:rust`。Node 侧从 `engine/tools/mentor_trial.js` 加载 `compute` 和 `pair`。Rust 命令 `native/retrieval/target/release/advisor-trial` 从标准输入读取单个 JSON 对象，输出一个 JSON 对象。协议版本 `v` 为 1。

1. 先固定无记忆基线、模型与稿件指纹。基线每条意见需要独立且稳定的 ID。为每个事件记录可核实时间和已授权的档案范围，无法确认的标签单列。毫秒时间统一成 UTC。
2. `compute({op:'plan',events,targets})` 计算各目标可读取的来源。事件含 `id,ms,scope,usable`，目标含 `id,ms,scope`。同时间、晚到、未授权、其他范围的记录都不加入历史。窗口按目标输入顺序返回，窗口内按时间和 ID 排序。若有录入延迟，使用实际可知时间与授权生效时间的较晚者。该函数仅用于实验切分，真实产品仍需工作台的来源、用途和模型检查。
3. 固定导师反馈到抽象检查项的映射。模拟批准应使用临时工作台，不得回填生产。每次保留提示词哈希、调用收据、激活项、候选和锚点。未获得授权的内容不进入请求。相同模型额外检查所有通用项可作为计算量对照。
4. 匿名混排新增意见，先对照本稿和原有批注判断 `supported`、`duplicate`、`false_positive` 或 `uncertain`，再揭示组别。未标注不代表正确或错误。原文可以定位仅说明引文存在，不能证明评论的推论成立。
5. `pair({id,group,baseline,augmented,labels,receipts})` 接收两组意见数组、按新增 ID 编制的标签字典和新增调用收据，返回 `trial` 以及技术意见保留数。每笔收据含唯一 `hash`、非负整数 `ms` 和 `usage` 内的 `prompt_tokens,completion_tokens,total_tokens`。图像及缓存已在输入中。沿用同一 ID 却改写原有字段会拒绝计分。科学意见取无特殊复核标记的 science，技术意见另含 quantitative、reproducibility 和 visual。
6. 调用 `compute({op:'score',events,rows,trials})`。每个标签行含 `id,group,scope,ms,history,eligible,base,memory`。其中 `history` 是此时评测者可见的历史 ID 有序子集。即使无记忆组的模型没有收到历史，评测者也要用相同历史确定重复机会。`eligible` 由独立核对确认先前已出现同类对象和修改动作后赋值。分母为零时不报减少比例。调用时长相加得到串行服务时间，不能冒充并行墙钟或导师审核工时。
7. 引文跨块可另用 `compute({op:'spans',cases})` 诊断。每个 case 包含 `id,blocks,anchor,quote`。blocks 只能给同一页原顺序的文本数组，anchor 为从零起算的块号。返回包含末块的 `end` 或 null。只允许连续文本和排版空白、字母行末断词变化。匹配不改变产品批注，不自动放行。

验证命令为 `npm test` 与 `npm run test:rust`。后者包含时序隔离、拒绝未来和重复记录、科学意见丢失及引文跨块测试。

模拟批准不等于真实导师授权。只有明确核实的历史关系可以写入正式档案。离线评测数据不得直接导入生产。
