# 本地 Rust 判据检索

默认安装继续使用 JavaScript。需要加速多轮判据检索时，在本地插件项目根目录运行以下命令。首次构建需要 Rust、Cargo 和锁定的依赖。常规安装不会运行 Cargo，npm 包仅包含 Rust 源文件和锁文件。

```sh
npm run build:rust
npm run test:rust
```

构建使用当前操作系统和架构，输出位于 `native/retrieval/target/release/advisor-rank`，Windows 下附加 `.exe`。使用 Cargo 默认的目标目录。只在本机信任的插件副本中启用该程序。

## 分两步选判据和证据

`criterionFirst` 与 `rustRank` 可以独立启用，默认均为 `false`。建议先按档案对照两种召回结果。下面的 Cordis 配置片段仅供参考。

```yaml
criterionFirst: true
rustRank: true
reviewTopK: 6
```

当 `criterionFirst` 开启且 `reviewTopK` 大于零，系统只按判据声明、触发条件和放行条件评分。档案在内存中另存一份判据与立场引用表，写入、撤销和重新打开档案时同步维护。排序前无需遍历每一条实证。若配置了语义筛选，审稿判据向量也只由这三个字段生成。此模式保留符合审批条件的 MUST_BLOCK，即使向量相似度不足。筛选后再为选中的判据加载全部阻塞、放行、豁免和依据。无查询时返回所有合格判据和立场。设置 `reviewTopK: 0` 恢复原有的全量或语义筛选逻辑。

这种模式可防止单条判据的历史案例数量影响排名。如果关键信息只存在于某段历史原文，相关判据也可能漏召回。使用原有匹配方式时，保持 `criterionFirst: false` 即可。两种方式均会完整展示选中卡片的已有证据。

## 使用

- 直接调用引擎时，在 `MemoryEngine.open` 的 `retrieval` 中设置 `rustRank: true`，使用大于零的 `reviewTopK`。显式设置 `rustRank: false` 可关闭。
- 在 DSH 中，使用插件设置 `rustRank: true` 或令宿主继承环境变量 `ADVISOR_RUST_RANK=1`。任一开关均会启用本地程序。实际加载的插件目录内应有本机构建的可执行文件。关闭插件开关并移除该变量后重启，即可恢复默认实现。
- `MemoryEngine.recallReview()`、`MemoryEngine.recall()`、`advisor_recall` 和支持异步组装的 DSH 提示词路径可以使用 Rust。直接调用同步的 `reviewCards()` 仍然使用 JS。没有查询、`reviewTopK` 为零、候选数量未超过该值时，无须计算 BM25。

## 排序与权限

引擎先排除过期、尚在提交中的判据，并执行已配置的语义过滤。每个引擎最多启动一个子进程，通过标准输入按行发送 JSON。索引内容仅包含参与匹配的判据与证据字段。程序没有接收档案路径、模型密钥或项目标识，不在命令行传递正文，不持久化索引，也不联网。

Rust 负责英文词项、汉字双字组、词频、倒排索引和 BM25 原始得分。JS 负责 Unicode 小写转换、余弦混合、强制保留 MUST_BLOCK、级别排序、同分顺序和完整证据渲染。选中卡片仍走现有审批流程。实验库中的 HNSW 和个性化模型尚未用于自动改变排序。

首个需要评分的查询建立索引。之后逐次比较按序排列的全文字段。一致时只发送查询，发生变化时重新建索引。返回时再次检查当前候选和证据，遇到并发变更会对最新内容用 JS 重算。上一步骤仍需遍历当前卡片，返回分数的数量也与候选数成正比。

## 故障与退出

二进制缺失或不可执行时使用 JS。子进程崩溃、回复协议错误或单次请求超过 10 秒时，关闭当前进程，并在 30 秒内直接回退到 JS。注入引擎的日志函数仅接收 `native_rank_fallback` 事件与空对象。空闲 30 秒自动释放进程及索引。主动调用 `engine.close()` 也会释放资源。DSH 卸载插件时调用此方法。

验证默认路径和开启后的完整回归可分别运行 `npm test` 与 `ADVISOR_RUST_RANK=1 npm test`。额外的 `npm run test:rust` 检查 Rust 单元测试、跨语言卡片一致性、并发修改、超时降级、缓存失效和模拟 Cordis 提示词组装。
