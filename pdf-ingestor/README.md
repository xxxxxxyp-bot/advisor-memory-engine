# advisor-pdf-ingest (Mac 批注 PDF 个人特征导入器)

面向 `Advisor-Memory-Engine` 的双通道历史审稿记录导入工具，用于将导师在 macOS「预览（Preview）」、PDF Expert、Zotero 或 GoodNotes/Notability 上留下的 **PDF 高亮/批注/画笔笔迹**，以及配套历史审稿文本，提炼为严格经过 `Proposals` 队列审批的个人偏好草案。

## 核心能力

1. **通道 A（结构化 PDF 批注提取，`PyMuPDF`）**
   - `Highlight` / `Underline` / `Squiggly` / `StrikeOut`：通过 `QuadPoints` 精确反查被画线的逐字原文（`exact_span`）及上下文窗口，映射批注颜色语义（如红=硬伤、黄=存疑、绿=亮点）与附带评语。
   - `Text` / `FreeText` / `Caret`：提取便签/文本框批注文字及同页最近邻正文。
   - `Ink` / `Line` / `Square` / `Circle` / `Polygon` / `PolyLine` / `Stamp`：通过并查集按空间距离聚类合并零散笔画，自动外扩上下文裁切 `180 DPI` 局部 PNG 并附上同页文本。
2. **通道 B（扁平化手写/圈画像素检测）**
   - 针对 GoodNotes/Notability 导出扁平化 PDF（无矢量 `Ink` 对象）或提供对比空白原稿 `--clean-pdf` 时，自动检测高饱和度红色/橙色/粉色手写笔迹簇并裁切局部图交由 VLM 识别。
3. **通道 C（配对纯文本审稿意见）**
   - 自动识别同目录 `<stem>.review.txt` / `<stem>.review.md` / `<stem>_review.txt` / `<stem>_review.md` 并配对原文正文。
4. **隐私模式（`--privacy-mode redact_excerpts`）**
   - 对论文标题、文件名哈希脱敏（`sha256[:10]`），并避免在输出摘要中暴露未发表稿件整段全文。
5. **Delta 图谱演化提案（不直接篡改活跃图谱）**
   - 所有产出的 `supersede`（如将底座规则升格为 `MUST_BLOCK`）、`adopt`（新增个人规则）、`exempt`（补充 `IGNORED_WHEN` 豁免/正例）均通过 `Advisor-Memory-Engine` 的 `propose()` 进入 `proposals.jsonl`（`pending`），须经导师在 DSH / Viewer 中确认才生效。

## 在 DSH 中一句话导入（推荐）

已集成原生工具 `advisor_ingest_pdf`，直接复用 DSH 当前配置的模型（支持多模态视觉模型，无需额外环境变量）：

> “帮我扫描 `/Users/你的名字/Desktop/历史批注论文/` 下的 PDF 批注，生成个人审稿规则提案。”

如需预览不入队，可要求“先按 `dryRun: true` 预览”；若处理未发表匿名稿，可要求“启用 `privacyMode: redact_excerpts`”。

## 独立 CLI 用法

```bash
# 先进入仓库下的 pdf-ingestor（或由 `npm run setup:advisor -- --setup-python` 自动安装）
cd pdf-ingestor

# 仅提取 PDF 批注与视觉裁切图（离线零 API 成本）
.venv/bin/advisor-pdf-ingest extract \
  ~/Desktop/annotated_papers \
  --out /tmp/pdf_extract_out

# 完整导入并写入指定记忆库 proposals.jsonl（支持 OpenAI 兼容或本地 Ollama）
export ADVISOR_VLM_BASE_URL="http://127.0.0.1:11434/v1"
export ADVISOR_VLM_API_KEY="ollama"
export ADVISOR_VLM_MODEL="qwen2.5vl:7b"

.venv/bin/advisor-pdf-ingest ingest \
  ~/Desktop/annotated_papers \
  --memory-dir ~/.dsh/advisor-memory \
  --out /tmp/pdf_ingest_out \
  --apply-proposals

# 审稿前视觉与结构自检（微小矢量字体 / 跨页重复插图 / 章节篇幅失衡 / 多子图密度）
.venv/bin/advisor-pdf-ingest audit \
  ~/Desktop/student_thesis.pdf
```

DSH 桌面端同样已注册工具 `advisor_audit_pdf`，审稿前可直接由模型或导师调用自检。
