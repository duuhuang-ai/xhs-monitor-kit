# 小红书选品监控系统（xhs-monitor-kit）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建并本地验证一套「飞书多维表格为库 + 本地 HTML 页面为前端」的小红书选品监控系统，最终交付 = GitHub 模板仓库 + 给对方的中文提示词 PROMPT.md。

**Architecture:** 单个零运行时依赖的 Node(≥18) 项目：`server.js` 同时提供静态页面、飞书 Open API 本地代理（规避 CORS、隐藏凭证）、60 秒调度滴答（每日 DAILY_HOUR 采集 + 启动补采）；`lib/collector.js` 抓取小红书商城无鉴权 API 写入多维表格（2 张表：商品 + 采集记录，记录 ID `{skuId}-{date}` 幂等）；前端 vanilla JS + 本地内置 echarts。

**Tech Stack:** Node.js ≥18（内置 fetch）、node:test、vanilla HTML/CSS/JS、ECharts（vendored）、飞书 Open API（tenant_access_token，自建应用）、小红书商城 API。

**Spec:** 本文件即 spec 与 plan 合体（对话中已获用户批准的方案，2026-11-25）。数据源细节全部经 2026-11-25 实测验证。

## Global Constraints

- 零 npm 运行时依赖（package.json 无 dependencies；仅 Node 内置模块 + vendored echarts.min.js）
- Node ≥18（内置 fetch）；本机为 v24
- 项目根目录：`/Users/huangdalu/Projects/xhs-monitor-kit`（不在 iCloud 同步的 Obsidian 库内）
- 凭证只存 `.env`（git-ignored），绝不进前端代码/响应
- 采集礼貌性：请求间隔 ≥1.5s，失败退避重试 ≤2 次
- UI 语言：中文；README 中英双语
- 仓库发布形态：GitHub 公开仓库（用户账号 duuhuang-ai），README 带 dsh badge
- 小红书 API 响应中的中文格式化数字（"已售 1.6万"）必须解析为数字
- 同日重复采集必须幂等（更新既有行，不新增行）

## 已验证的数据源事实（实测，2026-11-25）

- 采集端点（无 cookie/无签名/默认 curl UA，2 个不同 item_id 均返回 200）：
  `GET https://mall.xiaohongshu.com/api/store/jpd/edith/detail/h5/toc?version=0.0.5&item_id={skuId}`
- 响应解析路径：`data.template_data[0]`
  - `sellerH5`: `{name, id(店铺ID), grade, sellerScore("4.44"), fansAmount("粉丝数 5335"), salesVolume("已售 1.6万"), logo}`
  - `descriptionH5`: `{name(完整标题), skuId}`
  - `priceH5`: `{highlightPrice(数字), priceIntegerPart, priceDecimalPart, itemAnalysisDataText("已售7391"=商品精确销量)}`
  - `carouselH5`: `{images: [{url:"//mall-i2.xhscdn.com/..."}]}` — dict 非 list；url 为协议相对，需补 `https:`
- 无效/下架商品：HTTP 200 + `{"error_code":602,"success":false,"msg":"item not found"}`
- 商品图片 URL 可直接热链（无 referer 校验，实测 200 image/webp）
- 已知合法 skuIds（用于测试）：`6ad4a5bfebaa4100015759b8`（KK考研英语的店）、`6a186abd818cb80001d8d08b`（和大白一起学的店）
- 商品链接格式：`https://www.xiaohongshu.com/goods/{id}`、`https://www.xiaohongshu.com/goods-detail/{id}`、裸 skuId（24-26 位十六进制）、分享文案中内嵌上述链接
- 飞书 Open API 域名 `open.feishu.cn`，浏览器 CORS 不保证 → 一切飞书请求走 server.js 代理

## 多维表格 Schema（setup.js 自动创建）

**表 1「商品」**（table id 记入 `.env` `TABLE_PRODUCTS_ID`）：
商品ID(Text 主键=skuId)、商品链接(Text)、标题(Text)、商品图(Text URL)、店铺名(Text)、店铺ID(Text)、价格(Number)、原价(Number)、店铺评分(Number)、店铺粉丝(Number)、店铺已售(Number)、最新销量(Number)、最近新增(Number)、最近新增区间(Text)、新增销量占比(Number)、日均销量(Number)、近7天增量(Number)、近14天增量(Number)、近30天增量(Number)、累计增幅(Number)、监控天数(Number)、状态(SingleSelect: 监控中/已下架/采集失败/已取消)、添加时间(DateTime)、最近更新(DateTime)

**表 2「采集记录」**（`TABLE_SNAPSHOTS_ID`）：
记录ID(Text 主键=`{skuId}-{YYYY-MM-DD}`)、商品ID(Text)、采集日期(Date)、价格(Number)、销量(Number)、销量变化(Number)、店铺已售(Number)、店铺粉丝(Number)、店铺评分(Number)

KPI 语义（lib/kpi.js 是唯一实现处）：
- 快照按日期字符串 `YYYY-MM-DD` 升序输入
- 最近新增 = 最新一条销量 − 上一条**不同日期**的销量；区间 = "起 至 止 · 跨N天"（N=日期差）
- 新增销量占比 = 最近新增 ÷ 最新销量（保留 2 位小数）
- 近K天增量 = 最新销量 − 「今天往前数第 K 天（含）或之前最近一条」的销量；无更早数据则取首条
- 日均销量 = (最新销量 − 首条销量) ÷ (最后日期 − 首日期天数，下限 1)
- 累计增幅 = (最新 − 首条) ÷ 首条
- 日期空洞容忍：不假设连续；缺失日期直接跳过

## REST API（server.js）

- `GET /api/products` → `{products: [商品行字段 + sparkline30d: [{date, sales}]], lastCollectAt}`
- `POST /api/products {input: 多行文本}` → `{results: [{input, ok, reason?, skuId?}]}`；成功者立即建商品行+当日快照
- `GET /api/products/{skuId}/history?days=90` → `{snapshots: [...], kpis: {...}}`
- `POST /api/collect` → 手动立即采集 `{ok, okCount, failedCount, errors}`
- `DELETE /api/products/{skuId}` → 状态改「已取消」（不删行）
- `GET /api/status` → `{lastCollectAt, nextRunAt, config: {dailyHour, port, baseAppToken 掩码}}`

## HTML 页面（public/）

- 列表页：顶栏（标题/添加商品按钮/立即采集按钮/上次采集时间/打开多维表格链接/搜索框）；表格 10 条/页，列：商品信息(缩略图+标题 a 链接跳小红书+店铺名+价格+划线原价)、销量趋势(近 30 天 SVG sparkline)、商品销量、最近新增(+N 与区间)、新增销量占比、日均销量、近7/14/30天增量、店铺已售、店铺粉丝、店铺评分、更新时间(相对时间)、操作(查看趋势/取消监控)；支持按增量排序
- 添加弹窗：textarea 多行粘贴；逐行结果 ✓/✗ 原因（非商品链接/已存在/商品不存在/网络失败）
- 趋势弹窗：商品信息头部 + ECharts 折线（指标单选：商品销量/店铺粉丝/店铺评分；范围单选：7/30/90 天）+ KPI 卡片（日均增量/近7/14/30天增量/累计增幅/预估近30天销售额=价格×近30天增量）+ 历史记录表（采集日期/价格/销量/销量变化）+ 查看小红书原链接/取消监控

## Review Focus

1. 输入为店铺链接/分享短链/垃圾文本时，POST /api/products 必须逐行给明确拒绝原因，不能 500 或静默成功（Task 1 测试）
2. 同日重复采集（手动+定时同天触发两次）不得产生重复快照行（Task 5 测试）
3. 采集日之间存在日期空洞（电脑关机 2 天）时 KPI 与趋势图不 NaN、不崩（Task 2 测试）
4. 小红书 API 返回 602（商品下架）时商品状态转「已下架」，历史数据保留，采集不中断（Task 5 测试）
5. 飞书 token 过期（2 小时）后长驻 server 的下一次请求必须自动刷新（Task 3 测试：把缓存 token 置为已过期值，断言重新取）

---

## Task 1: 脚手架 + lib/xhs.js

**Files:**
- Create: `package.json`、`.gitignore`、`.env.example`、`lib/xhs.js`、`bin/collect.js`（此任务内仅 --dry-run 路径）、`test/parse.test.js`

**Interfaces:**
- Produces: `parseInput(input: string) → {skuIds: string[], errors: [{input: string, reason: string}]}`；`parseCnNumber(text: string) → number | null`；`fetchProduct(skuId: string) → Promise<ProductRaw>`；`class XhsProductNotFoundError extends Error`；`ProductRaw = {skuId, title, price, sales, shopId, shopName, shopScore, shopFans, shopTotalSales, images: string[]}`；常量 `XHS_API_URL(skuId)`、`GOODS_LINK(skuId)`

- [ ] **Step 1: 写失败测试** `test/parse.test.js`（node:test）：parseCnNumber 用例：`"已售 1.6万"→16000`、`"粉丝数 5335"→5335`、`"已售7931"→7931`、`"4.2万"→42000`、`"已售 9800+"→9800`、`"abc"→null`、`""→null`；parseInput 用例：goods 链接、goods-detail 链接、裸 24 位 hex、多行混合（2 好 1 坏）、分享文案含链接、店铺链接 `https://www.xiaohongshu.com/user/profile/xxx` 拒绝、`mall.xiaohongshu.com` 店铺页拒绝、空行忽略、垃圾文本拒绝
- [ ] **Step 2: 运行确认失败**：`node --test test/` → FAIL（模块不存在）
- [ ] **Step 3: 实现 lib/xhs.js**：parseCnNumber 用正则 `([\d.,]+)\s*([万亿千百]?)` 归一；parseInput 逐行提取 `item_id`/`goods\/(\w+)`/`goods-detail\/(\w+)`/裸 hex `[0-9a-f]{24,26}`，其余进 errors（含具体 reason）；fetchProduct 用内置 fetch + 浏览器 UA 头，602/`success:false` 抛 XhsProductNotFoundError，网络错误重试 2 次（指数退避 2s/4s）
- [ ] **Step 4: 运行确认通过**：`node --test test/` → PASS
- [ ] **Step 5: 真实 API 冒烟**：`node bin/collect.js --once --dry-run --sku 6ad4a5bfebaa4100015759b8 6a186abd818cb80001d8d08b --out /tmp/xhs-smoke.json` → 输出 2 个 ProductRaw（title/price/sales/shop* 均非空，images≥1）；`node bin/collect.js --once --dry-run --sku 000000000000000000000000` → 明确报 XhsProductNotFoundError
- [ ] **Step 6: git commit** `feat(xhs): link parsing, cn-number parsing, live product fetch`

## Task 2: lib/kpi.js

**Files:**
- Create: `lib/kpi.js`、`test/kpi.test.js`

**Interfaces:**
- Consumes: 无（纯函数，输入快照数组）
- Produces: `computeKpis(snapshots: [{date: 'YYYY-MM-DD', sales, price, shopTotalSales, fans, score}]) → {latestSales, latestPrice, recentDelta, recentPeriodText, recentDeltaRatio, dailyAvg, delta7d, delta14d, delta30d, totalGrowthPct, monitoredDays, snapshotCount}`；`buildSparkline(snapshots, days) → [{date, sales}]`

- [ ] **Step 1: 写失败测试**：单点（1 条快照 → recentDelta=0, delta*=0, monitoredDays=0）；连续 7 天（手算期望值断言）；跳日空洞（day1, day2, day5 → delta3d 无更早取首条，不 NaN）；万位约数输入
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现纯函数**（语义见上方 KPI 语义节）
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: git commit** `feat(kpi): snapshot analytics with date-hole tolerance`

## Task 3: lib/feishu.js

**Files:**
- Create: `lib/feishu.js`、`test/feishu.test.js`（仅纯逻辑部分：token 过期判断、payload 映射）
- 前置：**用户提供自建应用 app_id/app_secret + 一个空多维表格链接**（用户创建：open.feishu.cn 建应用 → 权限 `bitable:app`（读写）→ 发布版本 → 飞书新建空 Base → 文档内「…→添加文档应用」把应用加为协作者）

**Interfaces:**
- Consumes: `.env` 配置（FEISHU_APP_ID, FEISHU_APP_SECRET, BASE_APP_TOKEN）
- Produces: `class FeishuClient { constructor(env); getToken(): Promise<string>（缓存，exp-5min 刷新）; ensureTables(): Promise<{productsTableId, snapshotsTableId}>（已存在同名表则复用，不重复建）; listProducts(): Promise<FeishuRecord[]>; upsertProduct(fields): Promise<recordId>; upsertSnapshot(fields): Promise<recordId>（按记录ID 幂等 search→update 或 create）; searchRecords(tableId, filter, fields); createRecord / updateRecord / batchCreateRecords; }`；`FeishuRecord = {record_id, fields}`

- [ ] **Step 1: 写失败测试**（纯逻辑）：token 过期判断（注入 fake clock / 过期值）；fields↔payload 映射函数（数字/文本/单选/日期时间戳毫秒）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现并用真实凭证实测**：`node -e` 冒烟：getToken → ensureTables（真实 Base 里出现 2 张表全字段）→ 手工 upsertProduct + upsertSnapshot ×2（同 ID 幂等）→ 飞书 UI 截图级确认（用户或我方浏览器）
- [ ] **Step 4: token 刷新测试**：置缓存 token 为已过期 → 断言重新请求 token
- [ ] **Step 5: git commit** `feat(feishu): bitable client with idempotent upserts`
- [ ] 注：「添加文档应用」确切 UI 路径记入 ledger（README 用）

## Task 4: setup.js

**Files:**
- Create: `setup.js`

**Interfaces:**
- Consumes: lib/feishu.js
- Produces: 交互式 CLI（readline）：输入 app_id/secret/Base 链接 → 解析 BASE_APP_TOKEN → ensureTables → 写 `.env`（含 TABLE_*_ID）→ 打印下一步指引

- [ ] **Step 1: 实现**（解析飞书 Base 链接 `https://xxx.feishu.cn/base/{app_token}` 或 `.../base/{app_token}?table=...`；写 .env 前 `.env` 存在则备份）
- [ ] **Step 2: 实测**：对真实空 Base 跑 setup.js 全流程 → .env 生成、飞书 UI 见 2 表全字段
- [ ] **Step 3: git commit** `feat(setup): interactive bitable bootstrap`

## Task 5: lib/collector.js

**Files:**
- Create: `lib/collector.js`、`bin/collect.js`（正式接通飞书）
- Modify: `bin/collect.js`（Task 1 的 dry-run 路径保留）

**Interfaces:**
- Consumes: lib/xhs.js、lib/kpi.js、lib/feishu.js
- Produces: `runCollection({feishu, dryRun?, onlySku?}) → Promise<{okCount, failedCount, errors: [{skuId, reason}]}>`；`addProduct(feishu, input) → {results: [{input, ok, reason?, skuId?}]}`（供 server POST /api/products 复用）；日志写 `logs/collect-YYYY-MM-DD.log`

- [ ] **Step 1: 写失败测试**（mock feishu + mock fetchProduct）：同日两次 runCollection → 第二次只 update 不 create（断言 create 调用次数不增）；602 → 商品状态「已下架」且继续处理后续商品；连续 3 次网络失败 → 状态「采集失败」；间隔节流存在（时间断言可宽松跳过——列为人工验证）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**：遍历「监控中」商品 → fetchProduct → upsertSnapshot（记录ID 幂等）→ 重算 KPI → upsertProduct；1.5s 间隔；每商品 2 次重试；addProduct = parseInput → 逐个 fetchProduct → 建商品行（状态 监控中）+ 当日快照 + KPI
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: 真实端到端**：`node bin/collect.js --once`（真实 Base，真实商品）→ 飞书 UI 确认商品行+快照行；再跑一次同日 → 行数不变
- [ ] **Step 6: git commit** `feat(collector): daily collection pipeline with idempotency and status machine`

## Task 6: server.js

**Files:**
- Create: `server.js`、`lib/store.js`（内存缓存商品+快照查询的薄封装，供路由用）

**Interfaces:**
- Consumes: lib/feishu.js、lib/collector.js、lib/kpi.js
- Produces: `startServer()`（http.createServer，PORT/DAILY_HOUR from .env）；REST API 见上节；`GET /api/status`；静态服务 `public/`；调度器：每 60s tick，本地时间到 DAILY_HOUR 且今日未采 → runCollection；启动时距 lastCollectAt > 26h → 立即补采；`lib/store.js: getProductsView(feishu) / getHistory(feishu, skuId, days)`

- [ ] **Step 1: 实现 + curl 验证**：启动后 `curl localhost:5666/api/status`、`/api/products`（空列表 JSON）；`POST /api/products`（真实链接 → ok:true；店铺链接 → ok:false reason）；`POST /api/collect`；`DELETE` → 状态变已取消
- [ ] **Step 2: 调度验证**：临时 `.env` DAILY_HOUR=当前小时 → 观察自动触发日志；重启补采验证（把 lastCollectAt 调旧）
- [ ] **Step 3: git commit** `feat(server): local web app, feishu proxy, scheduler`

## Task 7: 前端

**Files:**
- Create: `public/index.html`、`public/app.js`、`public/style.css`、`public/vendor/echarts.min.js`（下载内置）

**Interfaces:**
- Consumes: Task 6 全部 REST API
- Produces: 见「HTML 页面」节；`frontend-design` skill 打磨视觉

- [ ] **Step 1: 下载 echarts.min.js 到 vendor/**（官方 dist，~1MB）
- [ ] **Step 2: 实现列表页 + 添加弹窗 + 趋势弹窗**（fetch API；sparkline 用内联 SVG；趋势图 ECharts；相对时间格式化）
- [ ] **Step 3: 浏览器实测**（bsk 打开 localhost:5666）：添加商品（好/坏链接）、列表渲染、趋势弹窗 7/30/90 切换、取消监控；截图确认
- [ ] **Step 4: git commit** `feat(web): product list, add dialog, trend modal`

## Task 8: README + E2E

**Files:**
- Create: `README.md`（中英双语）

- [ ] **Step 1: 写 README**：前置条件、飞书自建应用创建步骤（含实测确认的「添加文档应用」路径，配截图路径 docs/img/）、空 Base 创建、setup、启动、OS 级 cron（macOS launchd / Windows 任务计划 `--once`）、故障排查（API 变化/602/token 过期/端口占用）、合规与限速说明
- [ ] **Step 2: E2E 清单实测**：全新 Base → setup → server → 添加 → 立即采集 → 趋势弹窗 → seed 模拟多日历史 → 次日增量语义验证
- [ ] **Step 3: git commit** `docs: bilingual readme + e2e validation`

## Task 9: 发布 + PROMPT.md

**Files:**
- Create: `PROMPT.md`

- [ ] **Step 1: 写 PROMPT.md**（中文提示词，交付给对方）：①目标与验收 ②首选路径=clone 仓库逐步指令（含飞书应用创建） ③无 GitHub 兜底=完整自建规格（端点/JSON 路径/解析规则/schema/调度语义/幂等键） ④合规注意
- [ ] **Step 2: 发布 GitHub 公开仓库**（gh repo create duuhuang-ai/xhs-monitor-kit --public --source . --push；README 带 dsh badge）——**推送前向用户确认仓库名与可见性**
- [ ] **Step 3: 最终全量测试** `node --test test/` → PASS
- [ ] **Step 4: git commit** `docs: recipient prompt + publish`
