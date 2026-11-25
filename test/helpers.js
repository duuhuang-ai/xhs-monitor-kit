'use strict';

/** 测试公共 mock：内存版飞书客户端 + 采集注入（collector/server 测试共用） */
const { XhsProductNotFoundError } = require('../lib/xhs.js');

// parseInput 只认 [0-9a-f]{16,32} 的 hex 商品 ID——测试 ID 必须用合法形状
const SKU1 = 'a'.repeat(24);
const SKU2 = 'b'.repeat(24);
const SKU_GONE = 'c'.repeat(24);
const SKU_NETFAIL = 'd'.repeat(24);
const SKU_CANCELLED = 'e'.repeat(24);
const SKU_DELISTED = 'f'.repeat(24);
const link = (sku) => `https://www.xiaohongshu.com/goods/${sku}`;

function makeMockFeishu() {
  const products = new Map(); // skuId → {record_id, fields}
  const snapshots = new Map(); // 记录ID → {record_id, fields}
  const calls = {
    createProduct: 0,
    updateProduct: 0,
    createSnapshot: 0,
    updateSnapshot: 0,
    statusUpdates: [], // [skuId, status]
  };
  const feishu = {
    calls,
    productsTableId: 'tblP',
    snapshotsTableId: 'tblS',
    seedProduct(fields) {
      const sku = fields['商品ID'];
      if (!products.has(sku)) products.set(sku, { record_id: `recP${products.size + 1}`, fields: { ...fields } });
    },
    seedSnapshot(fields) {
      if (!snapshots.has(fields['记录ID'])) snapshots.set(fields['记录ID'], { record_id: `recS${snapshots.size + 1}`, fields: { ...fields } });
    },
    async listProducts() {
      return [...products.values()];
    },
    async listSnapshots(skuId) {
      return [...snapshots.values()].filter((r) => r.fields['商品ID'] === skuId);
    },
    async listRecords(tableId) {
      if (tableId === 'tblP') return [...products.values()];
      return [...snapshots.values()];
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

function fixtureProduct(skuId) {
  return {
    skuId,
    title: `商品 ${String(skuId).slice(0, 4)}`,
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

/** seed 一条快照（helper） */
function snapshotFields(skuId, date, sales, extra = {}) {
  return {
    记录ID: `${skuId}-${date}`,
    商品ID: skuId,
    采集日期: date,
    价格: extra.price ?? 26.8,
    销量: sales,
    销量变化: extra.salesChange ?? 0,
    店铺已售: extra.shopTotalSales ?? 16000,
    店铺粉丝: extra.fans ?? 5335,
    店铺评分: extra.score ?? 4.44,
  };
}

module.exports = {
  SKU1, SKU2, SKU_GONE, SKU_NETFAIL, SKU_CANCELLED, SKU_DELISTED,
  link, makeMockFeishu, fixtureProduct, makeFetchImpl, snapshotFields,
};
