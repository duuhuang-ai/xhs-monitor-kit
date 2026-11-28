# 小红书选品监控 · xhs-monitor-kit

用**飞书多维表格**当数据库、**本地网页**做管理的选品监控系统：粘贴小红书商品链接即可加入监控，每天自动采集销量、价格、店铺数据，页面上一眼看到销量趋势和增量。

零依赖：克隆即用，`npm install` 都不需要（纯 Node ≥18 标准库）。

![商品列表](docs/img/list.png)

**English intro below（中文为主，英文速览见文末）。**

---

## 它能做什么

- **添加商品**：粘贴商品链接（支持 `xiaohongshu.com/goods/...`、分享文案里夹的链接、纯商品 ID），每行一个，批量添加。**只支持商品链接，不支持店铺链接。**
- **每日采集**：每天定时抓取每个商品的 销量 / 价格 / 到手价 / 店铺已售 / 粉丝 / 评分，写入多维表格「采集记录」表，并重算商品行的 KPI（日均销量、近 7/14/30 天增量、累计增幅）。
- **本地页面**：`http://localhost:5666` 查看与管理的账本式页面——商品列表、迷你趋势图、添加弹窗、销量趋势大图（指标×时间范围可切换）、历史记录表、取消监控。
- **选品分类**：列表顶部分类条「低粉爆款 / 销量飙升」一键过滤（口径与超级薯选品库一致：低粉爆款=粉丝 1~999 且总销量≥3×粉丝；销量飙升=近 14 天较前 14 天增长>10% 且日均>5），命中商品行内带徽章，点「分类规则」看完整说明。
- **销量提醒**：配置飞书群机器人 Webhook + 一个阈值条件（昨日销量 / 日均增量 / 近 7/14/30 天增量达到 N 件），每轮采集后自动评估并以飞书消息卡片（含「查看商品」按钮）推送到群；跨过阈值只发一次、回落再跨过重发，可发测试消息验证配置。
- **数据在你自己手里**：所有数据存在你自己的飞书多维表格里，页面和采集程序都在你本机跑，不经过任何第三方服务器。

![添加商品](docs/img/add-dialog.png)

![销量趋势](docs/img/trend-modal.png)

## 架构

```
浏览器 (public/ 静态页面)
   │  fetch localhost:5666
   ▼
本地 server.js（Node，零依赖）
   │            │
   │            └──▶ 飞书 base-api.feishu.cn（用多维表格授权码鉴权）
   │                  └─ 数据真正落库：你的多维表格
   └──▶ mall.xiaohongshu.com 公开商品接口（无登录、无签名）
         └─ 采集字段：销量/价格/店铺名/店铺评分/粉丝/已售/图片

调度：server 内置（默认每天 09:00，DAILY_HOUR 可改），重启后断点自动补采
```

两张表：

| 表 | 内容 |
|---|---|
| **商品** | 每个监控商品一行：标题、链接、价格、原价、销量、店铺信息、状态（监控中/已下架/采集失败/已取消）、全部 KPI 字段 |
| **采集记录** | 每商品每天一行：日期、价格、销量、销量变化、店铺快照（幂等：同日重跑覆盖同一行，不产生重复） |

## 快速开始（5 分钟）

### 前置条件

- Node.js ≥ 18（`node -v` 检查）
- 一个飞书账号（个人版/企业版均可，国际版 larksuite 见 `.env.example` 注释）

### 第 1 步：建一个空的多维表格

打开飞书网页端 → 左侧「**云文档**」→「**云盘**」→ 右上角「**新建**」→「**多维表格**」→ 选「**新建多维表格**」（空白模板）。

> ⚠️ 一定要从「云盘」入口新建（新建到「我的文件夹」）。从「云文档主页」新建会落到「我的文档库」，得到 `/wiki/` 链接——**`/wiki/` 链接本工具用不了**（那需要额外转换）。看一眼浏览器地址栏：正确链接形如
> `https://xxx.feishu.cn/base/Abc123Xyz456...`（`/base/` 后面那串就是 App Token）

### 第 2 步：获取授权码

打开刚建好的多维表格 → 顶栏「**插件**」按钮（拼图图标，在「自动化」旁边）→ 插件面板拉到最底「自定义插件」→「**获取授权码**」→ 弹窗里勾选「启用授权码」→ 复制 `pt-` 开头的那串码。

> 授权码默认**永久有效**，只能操作这一个 Base，权限等同你本人。别外传；随时可在同一弹窗里关闭或更新。

### 第 3 步：初始化

```bash
git clone https://github.com/duuhuang-ai/xhs-monitor-kit.git   # 或下载 zip 解压
cd xhs-monitor-kit
node setup.js
```

按提示粘贴两样东西：**多维表格链接**、**授权码**（也可以一条命令带参数：`node setup.js --url https://xxx.feishu.cn/base/xxxx --token pt-xxxx`）。

setup 会自动：验证授权码可用 → 创建「商品」「采集记录」两张表（含全部字段）→ 删掉引导用的「数据表」→ 生成 `.env` 配置文件（含表 ID）。重复运行安全，不会重复建表。

### 第 4 步：启动

```bash
node server.js        # 或 npm start
```

浏览器打开 `http://localhost:5666`，粘贴商品链接添加，点「立即采集」或等每日定时。**推荐让 server 常驻**（终端别关，或见下节做成开机自启），它负责每日自动采集。

## 每天自动采集的两种方式

1. **server 常驻（推荐）**：`DAILY_HOUR=9` 表示每天 09:00 自动采集（本地时区）。server 重启不丢状态：当天已采集过就不重复，隔天没开机则启动后自动补一次。

2. **不开 server、用系统定时任务**（只写数据、看数据时才开 server）：
   - macOS（launchd）：
     ```bash
     cat > ~/Library/LaunchAgents/com.xhs-monitor.collect.plist << 'EOF'
     <?xml version="1.0" encoding="UTF-8"?>
     <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
     <plist version="1.0"><dict>
       <key>Label</key><string>com.xhs-monitor.collect</string>
       <key>ProgramArguments</key><array>
         <string>/usr/local/bin/node</string>
         <string>/Users/你的用户名/xhs-monitor-kit/bin/collect.js</string>
         <string>--once</string>
       </array>
       <key>StartCalendarInterval</key><dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
       <key>WorkingDirectory</key><string>/Users/你的用户名/xhs-monitor-kit</string>
     </dict></plist>
     EOF
     launchctl load ~/Library/LaunchAgents/com.xhs-monitor.collect.plist
     ```
     （`which node` 确认 node 路径；日志在 `logs/collect-*.log`）
   - Windows（任务计划程序）：
     ```
     schtasks /Create /SC DAILY /ST 09:00 /TN "xhs-monitor" /TR "node C:\xhs-monitor-kit\bin\collect.js --once"
     ```

## 销量提醒（推送到飞书群）

1. 飞书群里：右上角「设置」→「群机器人」→「添加机器人」→「自定义机器人」，复制 Webhook 地址（形如 `https://open.feishu.cn/open-apis/bot/v2/hook/xxxx`）。[官方图文教程](https://yulu-tech.feishu.cn/docx/CIJydfDCOoYFnDxQvijcadQlnxg)
2. 页面右上角「销量提醒」铃铛 → 开启开关、粘贴 Webhook、选一个条件（昨日销量 / 日均增量 / 近 7/14/30 天增量达到 N 件）→ 先「发送测试」到群里确认能收到 →「保存」。
3. 之后每轮每日采集（或手动「立即采集」）完成时自动评估：命中条件的商品各发一条飞书**消息卡片**——红色题头「销量提醒」+ 商品名，正文展示触发条件、当前值（红字）、日均 / 近 14 / 近 30 天增量，附「查看商品」按钮直达商品页；会话列表里还有一行摘要预览。测试消息同为卡片样式。

![销量提醒设置](docs/img/alert-settings.png)

去重语义：跨过阈值只发一次，回落到阈值下方后重新计数，再次跨过会再发；发送失败下轮自动重试。设置保存在本地 `alerts.json`（已 gitignore），多维表格结构不变。

> ⚠️ Webhook 地址等同群消息权限，不要发到公开场合；怀疑泄露就在群机器人设置里删除重建。

## 故障排查

| 现象 | 原因与解法 |
|---|---|
| 添加商品报「item not found / 602」 | 商品已下架或链接错了。正常机制：会标记「已下架」，不再采集；想重来可在多维表格里把状态改回「监控中」 |
| setup 提示授权码无效 | ① 授权码和 Base 不配对（授权码只对一个 Base 有效）② 授权码被关闭/重置，重新到「插件→获取授权码」复制 |
| setup 报「这是 /wiki/ 链接」 | 按「第 1 步」从**云盘**新建 Base，用 `/base/` 链接 |
| 页面打不开 | server 没启动，或端口被占（改 `.env` 里 `PORT` 重启） |
| 采集连续「采集失败」 | 通常是网络问题或上游接口变动。先 `node bin/collect.js --once` 看报错；若小红书接口结构变了，改 `lib/xhs.js`（全项目唯一对接小红书的文件），提 issue/PR 一起修 |
| 提醒测试收不到 | 检查 Webhook 是否复制完整（`hook/` 后整串）；测试消息在「发送测试」时用的是输入框当前的地址，保存后才写进设置；群机器人若开了关键词校验，消息需包含关键词；提醒为消息卡片（卡片 2.0），客户端过旧收不到时升级飞书 |
| 想看原始采集日志 | `logs/collect-YYYY-MM-DD.log` |

## 环境变量参考（.env）

| 变量 | 说明 |
|---|---|
| `PERSONAL_BASE_TOKEN` | 多维表格授权码（必填） |
| `BASE_APP_TOKEN` | Base 的 app token（必填，`/base/` 链接末段） |
| `BASE_API_URL` | 默认飞书域名；国际版改成 `https://base-api.larksuite.com/open-apis` |
| `TABLE_PRODUCTS_ID` / `TABLE_SNAPSHOTS_ID` | setup 自动填写，别手改 |
| `PORT` | 本地页面端口（默认 5666） |
| `DAILY_HOUR` | 每日采集小时 0-23（默认 9；设成 `off` 或负数 = 关闭自动采集，数据仍可手动/系统定时采集） |

## 合规与克制

- 只采集**公开商品页**的公开数据（销量/价格/店铺信息），无需登录小红书，不抓取任何私人信息。
- 采集间隔默认 1.5 秒/商品、每天一轮，属于个人选品研究的温和频率。请勿改小间隔、加多轮次去压上游接口。
- 授权码=你的飞书权限，**不要**提交进 git、发到群里。本仓库已把 `.env*` 全部 ignore。
- 数据仅供个人研究，别用于爬库转售之类的用途。

## 测试与开发

```bash
node --test        # 114 个用例：解析/KPI/分类/提醒/飞书映射/采集调度/server
```

模块一览：`lib/xhs.js`（小红书接口与链接解析）· `lib/kpi.js`（增量与 KPI 口径）· `lib/categories.js`（低粉爆款/销量飙升判定）· `lib/alerts.js`（销量提醒设置与飞书 Webhook 推送）· `lib/feishu.js`（授权码鉴权+建表+幂等读写）· `lib/collector.js`（采集编排与状态机）· `lib/store.js`（页面数据聚合）· `server.js`（本地 server+调度+静态页）。

---

## English quick look

**xhs-monitor-kit** — a Xiaohongshu product-sales monitor with a Feishu Bitable database and a local web UI. Paste product links (goods links only), and a daily job records each item's sales / price / shop stats into *your own* Bitable; a ledger-style local page shows category tabs (low-fan hits / rising sellers, same criteria as the Shu selection library), sparklines, deltas, KPI cards and a full trend chart per product. Optional sales alerts push to a Feishu group as interactive cards (with a "view product" button) via a custom-bot webhook when a threshold (yesterday sales / daily avg / 7/14/30-day growth) is crossed — once per crossing, re-armed after falling back below. Zero npm dependencies — plain Node ≥18.

Quick start: create an empty Bitable **from the Drive page** (must yield a `/base/...` URL) → get a personal base token via the Bitable 「插件 → 获取授权码」 panel → `node setup.js` (paste link + token; it builds both tables and writes `.env`) → `node server.js` → open `http://localhost:5666`.

Daily runs: keep the server running (built-in scheduler, `DAILY_HOUR=9`, auto catch-up after downtime) or schedule `node bin/collect.js --once` via launchd / Windows Task Scheduler. Idempotent by design: re-running the same day overwrites the same row; KPIs are recomputed from full history. Only public product data, no login, 1.5s per item per day. Troubleshooting and full field reference in the Chinese section above; `lib/xhs.js` is the single file to touch if the upstream API changes.

---

Handing this to a friend? Give them [PROMPT.md](PROMPT.md) — a ready-to-paste prompt for any AI coding agent that sets the whole thing up in ~15 minutes.

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
