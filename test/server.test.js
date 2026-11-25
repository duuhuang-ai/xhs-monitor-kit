'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { startServer, shouldCollectNow } = require('../server.js');
const { SKU1, link, makeMockFeishu, makeFetchImpl, snapshotFields } = require('./helpers.js');

const SAME_HOUR = 9;

/** 启动注入式 server（临时端口 + 免调度 + 免落盘） */
async function boot(feishu, opts = {}) {
  const srv = await startServer({
    feishu,
    fetchProductImpl: makeFetchImpl(),
    port: 0,
    dailyHour: null, // 测试中禁用调度
    tickMs: 60_000,
    stateFile: null,
    ...opts,
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const j = async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => null), text: await res.text().catch(() => '') };
  };
  return { srv, j, close: () => new Promise((r) => srv.http.close(r)) };
}

// ---------- shouldCollectNow（纯函数：调度判定） ----------

test('shouldCollectNow: 当日已采 → false（即使过了采集小时）', () => {
  const now = new Date('2026-11-25T10:00:00').getTime();
  const last = new Date('2026-11-25T09:05:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: last, dailyHour: SAME_HOUR }), false);
});

test('shouldCollectNow: 新的一天 + 已到采集小时 → true', () => {
  const now = new Date('2026-11-26T09:01:00').getTime();
  const last = new Date('2026-11-25T09:05:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: last, dailyHour: SAME_HOUR }), true);
});

test('shouldCollectNow: 新的一天 + 未到采集小时 + 昨日刚采 → false', () => {
  const now = new Date('2026-11-26T07:00:00').getTime();
  const last = new Date('2026-11-25T22:05:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: last, dailyHour: SAME_HOUR }), false);
});

test('shouldCollectNow: 停机超 26h（跨过整个采集窗口）→ true（补采）', () => {
  const now = new Date('2026-11-27T07:00:00').getTime(); // 距上次 33h，未到今日小时
  const last = new Date('2026-11-25T22:00:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: last, dailyHour: SAME_HOUR }), true);
});

test('shouldCollectNow: 从未采过 + 未到小时 → false', () => {
  const now = new Date('2026-11-26T07:00:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: null, dailyHour: SAME_HOUR }), false);
});

test('shouldCollectNow: 从未采过 + 已到小时 → true', () => {
  const now = new Date('2026-11-26T09:00:00').getTime();
  assert.equal(shouldCollectNow(now, { lastCollectAt: null, dailyHour: SAME_HOUR }), true);
});

// ---------- REST API ----------

test('GET /api/status: 返回配置（token 掩码）与调度信息', async () => {
  const feishu = makeMockFeishu();
  feishu.baseAppToken = 'JJfMbh8JuaT8wSs6szPcuocZnCc';
  const { srv, j, close } = await boot(feishu, { dailyHour: SAME_HOUR });
  try {
    const { status, json } = await j('GET', '/api/status');
    assert.equal(status, 200);
    assert.equal(json.lastCollectAt, null);
    assert.equal(json.config.dailyHour, SAME_HOUR);
    assert.match(json.config.baseAppToken, /^JJfM.*ZnCc$/);
    assert.equal(
      json.config.baseAppUrl,
      'https://feishu.cn/base/JJfMbh8JuaT8wSs6szPcuocZnCc',
      'baseAppUrl=完整 Base 链接（非机密，供「打开多维表格」）'
    );
    assert.ok(!JSON.stringify(json).includes('pt-'), '不得泄漏授权码');
    assert.ok(!JSON.stringify(json).includes('PcuocZnCcZZZ'), '掩码后不得含完整 token');
  } finally {
    await close();
  }
});

test('GET /api/products: 空列表 → products: []', async () => {
  const { j, close } = await boot(makeMockFeishu());
  try {
    const { status, json } = await j('GET', '/api/products');
    assert.equal(status, 200);
    assert.deepEqual(json.products, []);
    assert.equal(json.lastCollectAt, null);
  } finally {
    await close();
  }
});

test('GET /api/products: 商品行 + sparkline30d', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: '监控中', 标题: '测试商品', 价格: 26.8, 最新销量: 130 });
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-23', 100));
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-24', 110));
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-25', 130));
  const { j, close } = await boot(feishu);
  try {
    const { status, json } = await j('GET', '/api/products');
    assert.equal(status, 200);
    assert.equal(json.products.length, 1);
    const p = json.products[0];
    assert.equal(p['商品ID'], SKU1);
    assert.ok(Array.isArray(p.sparkline30d) && p.sparkline30d.length === 3);
    assert.deepEqual(p.sparkline30d[0], { date: '2026-11-23', sales: 100 });
  } finally {
    await close();
  }
});

test('POST /api/products: 好/坏混合输入逐行结果（不 500）', async () => {
  const { j, close } = await boot(makeMockFeishu());
  try {
    const { status, json } = await j('POST', '/api/products', {
      input: `${link(SKU1)}\nhttps://www.xiaohongshu.com/user/profile/xxx`,
    });
    assert.equal(status, 200);
    assert.equal(json.results.length, 2);
    const good = json.results.find((r) => r.ok);
    const bad = json.results.find((r) => !r.ok);
    assert.equal(good.skuId, SKU1);
    assert.equal(bad.ok, false);
    assert.match(bad.reason, /店铺/);
  } finally {
    await close();
  }
});

test('POST /api/products: 空 body / 非法 JSON → 400 不崩', async () => {
  const { srv, j, close } = await boot(makeMockFeishu());
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    assert.equal(res.status, 400);
    const { status, json } = await j('POST', '/api/products', {});
    assert.equal(status, 400);
    assert.match(json.error, /input/);
  } finally {
    await close();
  }
});

test('POST /api/collect: 手动采集返回 summary', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: '监控中' });
  const { j, close } = await boot(feishu);
  try {
    const { status, json } = await j('POST', '/api/collect');
    assert.equal(status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.okCount, 1);
    assert.ok(json.lastCollectAt);
  } finally {
    await close();
  }
});

test('POST /api/collect: 采集中并发请求 → 409', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: '监控中' });
  const slowFetch = async (skuId) => {
    await new Promise((r) => setTimeout(r, 150));
    return makeFetchImpl()(skuId);
  };
  const { j, close } = await boot(feishu, { fetchProductImpl: slowFetch });
  try {
    const first = j('POST', '/api/collect');
    await new Promise((r) => setTimeout(r, 30));
    const { status, json } = await j('POST', '/api/collect');
    assert.equal(status, 409);
    assert.match(json.error, /正在采集/);
    const done = await first;
    assert.equal(done.json.ok, true);
  } finally {
    await close();
  }
});

test('DELETE /api/products/{sku}: 状态 → 已取消', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: '监控中' });
  const { j, close } = await boot(feishu);
  try {
    const { status, json } = await j('DELETE', `/api/products/${SKU1}`);
    assert.equal(status, 200);
    assert.ok(json.ok);
    assert.deepEqual(feishu.calls.statusUpdates.at(-1), [SKU1, '已取消']);
  } finally {
    await close();
  }
});

test('DELETE /api/products/{sku}: 不存在 → 404', async () => {
  const { j, close } = await boot(makeMockFeishu());
  try {
    const { status } = await j('DELETE', `/api/products/${SKU1}`);
    assert.equal(status, 404);
  } finally {
    await close();
  }
});

test('GET /api/products/{sku}/history: 快照 + KPI', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: '监控中' });
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-23', 100, { salesChange: 0 }));
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-24', 110, { salesChange: 10 }));
  feishu.seedSnapshot(snapshotFields(SKU1, '2026-11-25', 130, { salesChange: 20 }));
  const { j, close } = await boot(feishu);
  try {
    const { status, json } = await j('GET', `/api/products/${SKU1}/history?days=90`);
    assert.equal(status, 200);
    assert.equal(json.snapshots.length, 3);
    assert.deepEqual(
      json.snapshots[0],
      { date: '2026-11-23', price: 26.8, sales: 100, salesChange: 0, fans: 5335, score: 4.44 },
      '历史条目含 fans/score（趋势弹窗店铺粉丝/评分指标）'
    );
    assert.equal(json.kpis.latestSales, 130);
    assert.equal(json.kpis.recentDelta, 20);
    assert.equal(json.kpis.monitoredDays, 2);
  } finally {
    await close();
  }
});

test('GET /: 静态服务 index.html', async () => {
  const { srv, close } = await boot(makeMockFeishu());
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const body = await res.text();
    assert.match(body, /<!DOCTYPE html>/i);
  } finally {
    await close();
  }
});

test('静态服务: 路径穿越 → 404（安全）', async () => {
  const { srv, close } = await boot(makeMockFeishu());
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/../package.json`);
    assert.equal(res.status, 404);
    const res2 = await fetch(`http://127.0.0.1:${srv.port}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(res2.status));
  } finally {
    await close();
  }
});

// ---------- parseDailyHour（DAILY_HOUR 环境变量解析） ----------

const { parseDailyHour } = require('../server.js');

test('parseDailyHour: 未设置/留空/非法 → 默认 9（NaN 永不采集的坑）', () => {
  assert.equal(parseDailyHour(undefined), 9);
  assert.equal(parseDailyHour(''), 9);
  assert.equal(parseDailyHour('   '), 9);
  assert.equal(parseDailyHour('abc'), 9);
});

test('parseDailyHour: 正常数字', () => {
  assert.equal(parseDailyHour('9'), 9);
  assert.equal(parseDailyHour('0'), 0);
  assert.equal(parseDailyHour('23'), 23);
  assert.equal(parseDailyHour(' 14 '), 14);
  assert.equal(parseDailyHour('3.7'), 4);
});

test('parseDailyHour: 超界 clamp 到 0-23', () => {
  assert.equal(parseDailyHour('25'), 23);
  assert.equal(parseDailyHour('-0'), 0);
});

test('parseDailyHour: off / 负数 → null（关闭调度）', () => {
  assert.equal(parseDailyHour('off'), null);
  assert.equal(parseDailyHour('OFF'), null);
  assert.equal(parseDailyHour('-1'), null);
});
