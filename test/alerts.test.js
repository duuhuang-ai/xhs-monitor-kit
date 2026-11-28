'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateSettings,
  updateSettings,
  loadAlerts,
  saveAlerts,
  metricValue,
  isHit,
  buildMessage,
  buildTestMessage,
  sendWebhook,
  runAlerts,
  evaluateAfterCollect,
  METRICS,
} = require('../lib/alerts.js');

const SKU = 'a'.repeat(24);
const HOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-uuid';

const SET = (o = {}) => ({
  enabled: true,
  webhookUrl: HOOK,
  metric: 'growth7d',
  threshold: 300,
  ...o,
});

const PF = (o = {}) => ({
  商品ID: SKU,
  状态: '监控中',
  标题: '夏季防晒冰袖女款',
  商品链接: `https://www.xiaohongshu.com/goods/${SKU}`,
  最近新增: 61,
  日均销量: 55,
  近7天增量: 430,
  近14天增量: 720,
  近30天增量: 1580,
  ...o,
});

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-alerts-'));
  return path.join(dir, name);
}

// ---------- 设置校验 ----------

test('validateSettings: 合法入参 → 归一化 settings', () => {
  const v = validateSettings({ enabled: true, webhookUrl: HOOK, metric: 'dailyAvg', threshold: '50' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.settings, { enabled: true, webhookUrl: HOOK, metric: 'dailyAvg', threshold: 50 });
});

test('validateSettings: enabled=true 时 Webhook 必须是飞书机器人地址', () => {
  const v = validateSettings({ enabled: true, webhookUrl: 'https://example.com/hook', metric: 'growth7d', threshold: 100 });
  assert.equal(v.ok, false);
  assert.match(v.error, /Webhook/);
});

test('validateSettings: 关闭状态允许空 Webhook（可先存草稿）', () => {
  const v = validateSettings({ enabled: false, webhookUrl: '', metric: 'growth7d', threshold: 100 });
  assert.equal(v.ok, true);
  assert.equal(v.settings.enabled, false);
});

test('validateSettings: metric 白名单外 → 拒绝', () => {
  const v = validateSettings({ enabled: true, webhookUrl: HOOK, metric: 'totalSales', threshold: 100 });
  assert.equal(v.ok, false);
  assert.match(v.error, /指标/);
});

test('validateSettings: 阈值须为正整数', () => {
  assert.equal(validateSettings(SET({ threshold: 0 })).ok, false);
  assert.equal(validateSettings(SET({ threshold: -5 })).ok, false);
  assert.equal(validateSettings(SET({ threshold: 3.5 })).ok, false);
  assert.equal(validateSettings(SET({ threshold: 'abc' })).ok, false);
});

// ---------- 持久化 ----------

test('loadAlerts: 缺失/损坏 → 默认值；保存后可回读', () => {
  const file = tmpFile('a.json');
  assert.deepEqual(loadAlerts(file).settings, {
    enabled: false,
    webhookUrl: '',
    metric: 'growth7d',
    threshold: 100,
  });
  fs.writeFileSync(file, '{corrupt json');
  const corrupt = loadAlerts(file);
  assert.equal(corrupt.settings.enabled, false);
  assert.deepEqual(corrupt.fired, {});

  saveAlerts(file, { settings: SET(), fired: { x: { metric: 'growth7d', value: 1, at: 't' } } });
  const back = loadAlerts(file);
  assert.equal(back.settings.threshold, 300);
  assert.equal(back.fired.x.value, 1);
});

test('updateSettings: 保存清空 fired；非法输入不落盘', () => {
  const file = tmpFile('b.json');
  saveAlerts(file, { settings: SET(), fired: { x: 1 } });
  const v = updateSettings(file, SET({ threshold: 500 }));
  assert.equal(v.ok, true);
  assert.equal(v.settings.threshold, 500);
  assert.deepEqual(loadAlerts(file).fired, {}, '设置变更 → 清空已提醒');

  const bad = updateSettings(file, SET({ metric: 'nope' }));
  assert.equal(bad.ok, false);
  assert.equal(loadAlerts(file).settings.threshold, 500, '失败请求不改文件');
});

// ---------- 评估 ----------

test('metricValue/isHit: 达标语义（≥ 阈值）、状态门槛、字段缺失', () => {
  assert.equal(metricValue(PF(), 'growth7d'), 430);
  assert.equal(metricValue(PF(), 'yesterdaySales'), 61);
  assert.equal(metricValue(PF({ 近7天增量: undefined }), 'growth7d'), null);

  assert.equal(isHit(PF(), SET()), 430); // 430 ≥ 300
  assert.equal(isHit(PF({ 近7天增量: 299 }), SET()), null); // 差 1 不触发
  assert.equal(isHit(PF({ 近7天增量: 300 }), SET()), 300); // 恰好达标 = 达到
  assert.equal(isHit(PF({ 状态: '采集失败' }), SET()), null);
  assert.equal(isHit(PF(), SET({ enabled: false })), null);
});

test('buildMessage: 教程示例格式（商品/触发条件/当前值/日均·14·30）', () => {
  const msg = buildMessage(PF(), SET(), 430);
  const lines = msg.split('\n');
  assert.equal(lines[0], '【销量提醒】');
  assert.equal(lines[1], '商品：夏季防晒冰袖女款');
  assert.equal(lines[2], `链接：https://www.xiaohongshu.com/goods/${SKU}`);
  assert.equal(lines[3], '触发条件：近 7 天增量达到 300');
  assert.equal(lines[4], '当前近 7 天增量：430');
  assert.equal(lines[5], '日均增量：55');
  assert.equal(lines[6], '近 14 天增量：720');
  assert.equal(lines[7], '近 30 天增量：1580');
});

test('buildMessage: 字段缺失 → 占位 —；缺链接时按商品ID补 GOODS_LINK', () => {
  const fields = PF({ 标题: 'X', 商品链接: '', 日均销量: undefined, 近14天增量: undefined, 近30天增量: undefined });
  const msg = buildMessage(fields, SET({ metric: 'dailyAvg', threshold: 50 }), 55);
  assert.match(msg, /链接：https:\/\/www\.xiaohongshu\.com\/goods-detail\//);
  assert.match(msg, /日均增量：55/);
  assert.match(msg, /近 14 天增量：—/);
  assert.match(msg, /近 30 天增量：—/);
});

test('buildTestMessage: 含连通性说明与当前设置', () => {
  const msg = buildTestMessage(SET());
  assert.match(msg, /测试消息/);
  assert.match(msg, /Webhook/);
  assert.match(msg, /近 7 天增量达到 300/);
});

// ---------- 发送 ----------

function okFetch() {
  return async () => ({ status: 200, json: async () => ({ code: 0, msg: 'success' }) });
}

test('sendWebhook: 飞书 code=0 → 成功；非 0 → 抛错带 msg；网络异常 → 抛错', async () => {
  await sendWebhook(HOOK, 'x', okFetch());

  const failFetch = async () => ({ status: 200, json: async () => ({ code: 19001, msg: 'sign match fail' }) });
  await assert.rejects(() => sendWebhook(HOOK, 'x', failFetch), /sign match fail/);

  const netFetch = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(() => sendWebhook(HOOK, 'x', netFetch), /ECONNREFUSED/);
});

// ---------- runAlerts（核心状态机） ----------

function alertsState(fired = {}) {
  return { settings: SET(), fired: { ...fired } };
}

test('runAlerts: 命中发送并记 fired；未开启空跑', async () => {
  const posts = [];
  const fetchImpl = async (url, init) => {
    posts.push(JSON.parse(init.body));
    return (okFetch())();
  };
  const alerts = alertsState();
  const r = await runAlerts({
    products: [PF(), PF({ 商品ID: 'b'.repeat(24), 近7天增量: 100 })], // 第二个未达标
    alerts,
    fetchImpl,
  });
  assert.equal(r.sent.length, 1);
  assert.equal(r.evaluated, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].msg_type, 'text');
  assert.match(posts[0].content.text, /夏季防晒冰袖女款/);
  assert.ok(alerts.fired[SKU], '发送成功 → 记 fired');
});

test('runAlerts: fired 去重——同值再跑不重发', async () => {
  const posts = [];
  const fetchImpl = async (url, init) => { posts.push(1); return (okFetch())(); };
  const alerts = alertsState({ [SKU]: { metric: 'growth7d', value: 430, at: 't' } });
  const r = await runAlerts({ products: [PF()], alerts, fetchImpl });
  assert.equal(r.sent.length, 0);
  assert.equal(posts.length, 0);
});

test('runAlerts: 跌破阈值清 fired，回升后再触发', async () => {
  const posts = [];
  const fetchImpl = async () => { posts.push(1); return (okFetch())(); };

  // 第一轮：命中 → fired
  const alerts = alertsState();
  await runAlerts({ products: [PF()], alerts, fetchImpl });
  assert.ok(alerts.fired[SKU]);

  // 第二轮：跌破 → fired 清除
  await runAlerts({ products: [PF({ 近7天增量: 100 })], alerts, fetchImpl });
  assert.equal(alerts.fired[SKU], undefined);

  // 第三轮：回升 → 再次发送
  const r3 = await runAlerts({ products: [PF()], alerts, fetchImpl });
  assert.equal(r3.sent.length, 1);
  assert.equal(posts.length, 2);
});

test('runAlerts: 发送失败不记 fired（下轮重试）', async () => {
  let attempt = 0;
  const flaky = async () => {
    attempt++;
    if (attempt === 1) return { status: 500, json: async () => null };
    return (okFetch())();
  };
  const alerts = alertsState();
  const r1 = await runAlerts({ products: [PF()], alerts, fetchImpl: flaky });
  assert.equal(r1.failed.length, 1);
  assert.match(r1.failed[0].error, /HTTP 500/);
  assert.equal(alerts.fired[SKU], undefined, '失败不落 fired');

  const r2 = await runAlerts({ products: [PF()], alerts, fetchImpl: flaky });
  assert.equal(r2.sent.length, 1, '下轮自动重试成功');
});

test('runAlerts: 非监控中商品跳过；日志回调可观测', async () => {
  const logs = [];
  const alerts = alertsState();
  const r = await runAlerts({
    products: [PF({ 状态: '已下架' }), PF({ 状态: '采集失败' })],
    alerts,
    fetchImpl: okFetch(),
    log: (m) => logs.push(m),
  });
  assert.equal(r.sent.length, 0);
  assert.equal(r.evaluated, 0);
  assert.equal(logs.length, 0);
});

// ---------- evaluateAfterCollect（server/bin 共用入口） ----------

test('evaluateAfterCollect: 未开启 → 空结果不建文件', async () => {
  const file = tmpFile('c.json');
  const feishu = { listProducts: async () => [{ fields: PF() }] };
  const r = await evaluateAfterCollect({ feishu, alertsFile: file, fetchImpl: okFetch() });
  assert.deepEqual(r, { sent: [], failed: [], evaluated: 0 });
  assert.equal(fs.existsSync(file), false);
});

test('evaluateAfterCollect: 开启 → 评估+发送+落盘；跳过非监控行', async () => {
  const file = tmpFile('d.json');
  saveAlerts(file, { settings: SET(), fired: {} });
  const feishu = {
    listProducts: async () => [
      { fields: PF() },
      { fields: PF({ 商品ID: 'c'.repeat(24), 状态: '已取消' }) },
    ],
  };
  const r = await evaluateAfterCollect({ feishu, alertsFile: file, fetchImpl: okFetch() });
  assert.equal(r.sent.length, 1);
  assert.equal(loadAlerts(file).fired[SKU].value, 430);
});
