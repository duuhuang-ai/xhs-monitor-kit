# 分类条与销量提醒（2026-11-28）

## 背景

用户对小红书选品监控工作台（多维表格 + 提示词方案）提出两点优化：

1. 商品列表上方新增「低粉爆款」「销量飙升」两个分类；去掉「最近新增销量」「预估近 30 天销售额」两个字段；「监控中的商品」保留，首页排版整体优化。
2. 参考超级薯选品库（monitor.rrpa.store）的销量提醒 + 飞书 Webhook 推送逻辑，做销量提醒功能。

## 成果

### 阶段 0：交互原型（已核对通过）

`docs/prototype/list-v2.html` 单文件原型（纸墨账本风格、无依赖），用户核对 6 个裁决点后按默认方案批准。

### 阶段 1：实现

**分类条（替代原三张概览卡）**

- 顶部 `.cats` 分类条：监控中的商品（默认）/ 低粉爆款 / 销量飙升，可点击过滤，右侧「分类规则」链接弹窗说明口径。
- 行内徽章：命中分类的商品标题旁显示「低粉爆款」「销量飙升」红描边徽章。
- 列表去掉「最近新增」列（10→9 列）；排序去掉「最近新增」，默认按「近 7 天增量」。
- 趋势弹窗 KPI 从 6 项减为 5 项（去掉「预估近 30 天销售额」）。

分类口径（与超级薯选品库一致）：

- **低粉爆款**：状态=监控中 且 店铺粉丝 1~999 且 最新销量 ≥ 粉丝×3。
- **销量飙升**：状态=监控中 且 监控满 28 天 且 近 14 天增量 > 70（日均>5×14 的稳健口径）且 较前 14 天增长 > 10%（前 14 天增量≤0 时取正增长即可）。
- 非监控中状态不参与分类；同一商品可同时命中两个分类。

**销量提醒**

- 设置存 `alerts.json`（已 gitignore）：`{ enabled, webhookUrl, metric, threshold, fired: {skuId: true} }`，一次仅一个条件。
- 指标五选一：昨日销量 / 日均增量 / 近 7/14/30 天增量（对齐选品库 SalesAlertModal）。
- 触发时机：每日采集完成 / `bin/collect.js --once` 完成后评估；页面「立即采集」亦触发。
- 去重语义：跨过阈值发一次并记 `fired`；回落到阈值下方清除计数，再次跨过重发；发送失败不记 `fired`，下轮采集自动重试；修改设置清空全部 `fired`。
- 消息格式对齐飞书教程示例：【销量提醒】/ 商品 / 链接 / 触发条件 / 当前值 / 日均·近 14·近 30 增量。
- API：`GET/PUT /api/alerts/settings`、`POST /api/alerts/test`（发送测试消息，不落设置）。
- Webhook 仅接受 `https://open.feishu.cn/open-apis/bot/v2/hook/...`（或 larksuite），`enabled=true` 时强校验。

**架构约束**

- **飞书多维表格 schema 零改动**：分类和提醒全部为本地计算，「最近新增」等字段照常写回表格（只是页面不再展示）。
- 零依赖不变：新增模块 `lib/categories.js`、`lib/alerts.js` 均为纯 Node 标准库。

## 涉及文件

| 文件 | 变更 |
|---|---|
| `lib/categories.js` | 新增：低粉爆款/销量飙升判定 |
| `lib/alerts.js` | 新增：设置存取/校验/评估/飞书 Webhook 发送 |
| `lib/kpi.js` | 新增 `baseSalesAt()` 窗口基准导出 |
| `lib/store.js` | `getProductsView` 附 `lowFanHit`/`risingHit` |
| `server.js` | alerts 三条路由 + 采集后挂钩 + 响应带 `alertsSent`/`alertsFailed` |
| `bin/collect.js` | `--once` 模式采集后评估提醒 |
| `public/index.html` | 分类条/铃铛/提醒设置弹窗/规则弹窗；删概览三卡与最近新增列 |
| `public/app.js` | 分类过滤与计数/徽章/提醒设置交互/消息预览联动 |
| `public/style.css` | 分类条/徽章/开关/表单/消息预览/规则弹窗样式 |
| `test/categories.test.js` | 新增 15 用例 |
| `test/alerts.test.js` | 新增 19 用例 |
| `.gitignore` | 增 `alerts.json` |
| `PROMPT.md` / `README.md` / wiki 教程 | 功能说明同步 |

## 测试

`node --test` 114 用例全绿（原 80 + categories 15 + alerts 19）。

踩坑记录：测试里构造双段 ramp 序列时第二段必须带 `dayOffset`，否则日期重叠被 `normalize` 同日去重后窗口错乱（生产快照带日期，原型无日期故无此坑）。

## 后续迭代

- **2026-11-28 下午：销量提醒卡片化。** 用户要求推送用「最新的样式」，纯文本升级为飞书消息卡片（卡片 2.0）：`lib/alerts.js` 的 buildMessage→buildCard、buildTestMessage→buildTestCard，sendWebhook 改发 `{msg_type:'interactive',card}`；设置弹窗内「消息预览」同步改为卡片式 DOM（index.html/style.css msg-head/msg-body/msg-btn），demo.html 再生成；测试断言全部改写为卡片结构，114 用例保持全绿。**当日用户已在真实飞书群实测「发送测试」送达成功**——卡片 2.0 经自定义机器人 webhook 推送无兼容问题。
