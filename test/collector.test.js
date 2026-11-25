'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { runCollection, addProduct, STATUS } = require('../lib/collector.js');
const { XhsProductNotFoundError } = require('../lib/xhs.js');

/** 内存版飞书 mock：模拟 upsert 幂等语义，记录调用计数 */
function makeMockFeishu() {
  const products = new Map(); // skuId → {record_id, fields}
  const snapshots = new Map(); // 记录ID → {record_id, fields}
  const calls = {
    createProduct: 0,
    updateProduct: 0,
    createSnapshot: 0,
    updateSnapshot: 0,
    statusUpdates: [], // [skuId, status]
    fetchedSkus: [],
  };
  const feishu = {
    calls,
    seedProduct(fields) {
      const sku = fields['商品ID'];
      if (!products.has(sku)) products.set(sku, { record_id: `recP${products.size + 1}`, fields: { ...fields } });
    },
    async listProducts() {
      return [...products.values()];
    },
    async listSnapshots(skuId) {
      return [...snapshots.values()].filter((r) => r.fields['商品ID'] === skuId);
    },
    async upsertProduct(fields) {
      const sku = fields['商品ID'];
      if (products.has(sku)) {
        const row = products.get(sku);
        row.fields = { ...row.fields, ...fields };
        calls.updateProduct++;
        return row.record_id;
      }
      const rec = `recP${products.size + 1}`;
      products.set(sku, { record_id: rec, fields: { ...fields } });
      calls.createProduct++;
      return rec;
    },
    async upsertSnapshot(fields) {
      const key = fields['记录ID'];
      if (snapshots.has(key)) {
        const row = snapshots.get(key);
        row.fields = { ...row.fields, ...fields };
        calls.updateSnapshot++;
        return row.record_id;
      }
      const rec = `recS${snapshots.size + 1}`;
      snapshots.set(key, { record_id: rec, fields: { ...fields } });
      calls.createSnapshot++;
      return rec;
    },
    async updateProductStatus(skuId, status) {
      calls.statusUpdates.push([skuId, status]);
      const row = products.get(skuId);
      if (row) row.fields['状态'] = status;
      return row ? row.record_id : null;
    },
  };
  return feishu;
}

// parseInput 只认 [0-9a-f]{16,32} 的 hex 商品 ID——测试 ID 必须用合法形状
const SKU1 = 'a'.repeat(24);
const SKU2 = 'b'.repeat(24);
const SKU_GONE = 'c'.repeat(24);
const SKU_NETFAIL = 'd'.repeat(24);
const SKU_CANCELLED = 'e'.repeat(24);
const SKU_DELISTED = 'f'.repeat(24);
const link = (sku) => `https://www.xiaohongshu.com/goods/${sku}`;

function fixtureProduct(skuId) {
  return {
    skuId,
    title: `商品 ${skuId.slice(0, 4)}`,
    price: 26.8,
    originPrice: 39.9,
    sales: 8000,
    shopId: 'shop1',
    shopName: '测试店铺',
    shopScore: 4.44,
    shopFans: 5335,
    shopTotalSales: 16000,
    images: ['https://img.example/1.webp'],
  };
}

function makeFetchImpl(overrides = {}) {
  return async (skuId) => {
    if (overrides.log) overrides.log.push(skuId);
    if (skuId === SKU_GONE) throw new XhsProductNotFoundError('item not found', skuId);
    if (skuId === SKU_NETFAIL) throw new Error('network timeout');
    const base = overrides.products && overrides.products[skuId];
    return base || fixtureProduct(skuId);
  };
}

const BASE_OPTS = { fetchProductImpl: makeFetchImpl(), intervalMs: 0, logFile: null, today: '2026-11-25' };

test('runCollection: 幂等——同日两次只建一条快照', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: STATUS.MONITORING, 标题: 'x' });

  await runCollection({ feishu, ...BASE_OPTS });
  const createsAfterFirst = feishu.calls.createSnapshot;
  assert.equal(createsAfterFirst, 1);

  await runCollection({ feishu, ...BASE_OPTS });
  assert.equal(feishu.calls.createSnapshot, 1, '第二次不应再创建快照');
  assert.equal(feishu.calls.updateSnapshot, 1, '第二次应为更新');
});

test('runCollection: 602 → 已下架，且继续处理后续商品', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU_GONE, 状态: STATUS.MONITORING });
  feishu.seedProduct({ 商品ID: SKU2, 状态: STATUS.MONITORING });

  const summary = await runCollection({ feishu, ...BASE_OPTS });

  assert.ok(feishu.calls.statusUpdates.some(([sku, st]) => sku === SKU_GONE && st === STATUS.DELISTED));
  assert.equal(summary.okCount, 1, '第二个商品应成功');
  assert.equal(summary.failedCount, 1);
  assert.match(summary.errors.find((e) => e.skuId === SKU_GONE).reason, /下架|不存在/);
});

test('runCollection: 网络失败 → 采集失败', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU_NETFAIL, 状态: STATUS.MONITORING });

  const summary = await runCollection({ feishu, ...BASE_OPTS });

  assert.ok(feishu.calls.statusUpdates.some(([sku, st]) => sku === SKU_NETFAIL && st === STATUS.FAILED));
  assert.equal(summary.okCount, 0);
  assert.equal(summary.failedCount, 1);
});

test('runCollection: 采集失败状态的商品会被重试并恢复监控中', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: STATUS.FAILED });

  const summary = await runCollection({ feishu, ...BASE_OPTS });

  assert.equal(summary.okCount, 1);
  const all = await feishu.listProducts();
  assert.equal(all[0].fields['状态'], STATUS.MONITORING, '成功后状态应恢复监控中');
});

test('runCollection: 已取消/已下架商品被跳过（不采集）', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU_CANCELLED, 状态: STATUS.CANCELLED });
  feishu.seedProduct({ 商品ID: SKU_DELISTED, 状态: STATUS.DELISTED });
  const fetched = [];
  const fetchProductImpl = makeFetchImpl({ log: fetched });

  const summary = await runCollection({ feishu, fetchProductImpl, intervalMs: 0, logFile: null, today: '2026-11-25' });

  assert.equal(summary.okCount, 0);
  assert.equal(fetched.length, 0, '不应发起任何采集请求');
});

test('runCollection: 重算 KPI 写回商品行（多日快照）', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: STATUS.MONITORING });
  // 预置 3 天历史：11-22=100, 11-23=110, 11-24=130（11-25 由 fetch 返回 sales=8000? 用 overrides 控制销量）
  feishu.upsertSnapshot({ 记录ID: `${SKU1}-2026-11-22`, 商品ID: SKU1, 采集日期: '2026-11-22', 销量: 100, 价格: 26.8, 销量变化: 0, 店铺已售: 0, 店铺粉丝: 0, 店铺评分: 0 });
  feishu.upsertSnapshot({ 记录ID: `${SKU1}-2026-11-23`, 商品ID: SKU1, 采集日期: '2026-11-23', 销量: 110, 价格: 26.8, 销量变化: 10, 店铺已售: 0, 店铺粉丝: 0, 店铺评分: 0 });
  feishu.upsertSnapshot({ 记录ID: `${SKU1}-2026-11-24`, 商品ID: SKU1, 采集日期: '2026-11-24', 销量: 130, 价格: 26.8, 销量变化: 20, 店铺已售: 0, 店铺粉丝: 0, 店铺评分: 0 });

  const fetchProductImpl = makeFetchImpl({ products: { [SKU1]: { ...fixtureProduct(SKU1), sales: 160 } } });
  await runCollection({ feishu, fetchProductImpl, intervalMs: 0, logFile: null, today: '2026-11-25' });

  const row = [...feishu.listProducts ? [] : []];
  const all = await feishu.listProducts();
  const fields = all[0].fields;
  assert.equal(fields['最新销量'], 160);
  assert.equal(fields['最近新增'], 30, '160 - 130');
  assert.equal(fields['监控天数'], 3, '11-22 至 11-25');
  assert.ok(fields['日均销量'] > 0);
});

test('runCollection: 更新不覆盖添加时间', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: STATUS.MONITORING, 添加时间: 111 });
  await runCollection({ feishu, ...BASE_OPTS });
  const all = await feishu.listProducts();
  assert.equal(all[0].fields['添加时间'], 111, '添加时间应保持原值');
});

test('runCollection: onlySku 过滤', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: 'sku1', 状态: STATUS.MONITORING });
  feishu.seedProduct({ 商品ID: SKU2, 状态: STATUS.MONITORING });
  const fetched = [];
  const fetchProductImpl = makeFetchImpl({ log: fetched });

  await runCollection({ feishu, fetchProductImpl, onlySku: SKU2, intervalMs: 0, logFile: null, today: '2026-11-25' });

  assert.deepEqual(fetched, [SKU2]);
});

test('addProduct: 正常链接 → 建商品行 + 当日快照', async () => {
  const feishu = makeMockFeishu();
  const r = await addProduct(feishu, link(SKU1), { ...BASE_OPTS });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[0].skuId, SKU1);
  assert.equal(feishu.calls.createProduct, 1);
  assert.equal(feishu.calls.createSnapshot, 1);
  const all = await feishu.listProducts();
  assert.equal(all[0].fields['状态'], STATUS.MONITORING);
});

test('addProduct: 店铺链接 → ok:false 带原因，不建行', async () => {
  const feishu = makeMockFeishu();
  const r = await addProduct(feishu, 'https://www.xiaohongshu.com/user/profile/xxx', { ...BASE_OPTS });
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].reason, /店铺/);
  assert.equal(feishu.calls.createProduct, 0);
});

test('addProduct: 已存在商品 → 更新不重建', async () => {
  const feishu = makeMockFeishu();
  feishu.seedProduct({ 商品ID: SKU1, 状态: STATUS.MONITORING, 标题: '旧标题', 添加时间: 111 });
  const r = await addProduct(feishu, link(SKU1), { ...BASE_OPTS });
  assert.equal(r.results[0].ok, true);
  assert.equal(feishu.calls.createProduct, 0, '不应重建商品行');
  assert.equal(feishu.calls.updateProduct, 1);
  const all = await feishu.listProducts();
  assert.equal(all[0].fields['添加时间'], 111, '添加时间保持');
});

test('addProduct: 602 → ok:false 不建行', async () => {
  const feishu = makeMockFeishu();
  const r = await addProduct(feishu, link(SKU_GONE), { ...BASE_OPTS });
  assert.equal(r.results[0].ok, false);
  assert.equal(feishu.calls.createProduct, 0);
  assert.match(r.results[0].reason, /下架|不存在/);
});

test('addProduct: 多行混合输入（2 好 1 坏）', async () => {
  const feishu = makeMockFeishu();
  const input = [
    link(SKU1),
    link(SKU_GONE),
    '随便一句话',
  ].join('\n');
  const r = await addProduct(feishu, input, { ...BASE_OPTS });
  assert.equal(r.results.length, 3);
  assert.equal(r.results.filter((x) => x.ok).length, 1);
  assert.equal(r.results.filter((x) => !x.ok).length, 2);
});
