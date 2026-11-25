'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  snapshotId,
  buildTablesSchema,
  productToFields,
  snapshotToFields,
  FeishuClient,
} = require('../lib/feishu.js');

// ---------- 记录 ID ----------

test('snapshotId: {skuId}-{YYYY-MM-DD}', () => {
  assert.equal(snapshotId('6ad4a5bfebaa4100015759b8', '2026-11-25'), '6ad4a5bfebaa4100015759b8-2026-11-25');
});

// ---------- 表 schema ----------

test('buildTablesSchema: 两张表、字段齐全', () => {
  const schema = buildTablesSchema();
  assert.equal(schema.length, 2);

  const products = schema.find((t) => t.name === '商品');
  assert.ok(products);
  const pNames = products.fields.map((f) => f.field_name);
  for (const name of [
    '商品ID', '商品链接', '标题', '商品图', '店铺名', '店铺ID', '价格', '原价',
    '店铺评分', '店铺粉丝', '店铺已售', '最新销量', '最近新增', '最近新增区间',
    '新增销量占比', '日均销量', '近7天增量', '近14天增量', '近30天增量',
    '累计增幅', '监控天数', '状态', '添加时间', '最近更新',
  ]) {
    assert.ok(pNames.includes(name), `商品表缺字段 ${name}`);
  }
  const status = products.fields.find((f) => f.field_name === '状态');
  assert.equal(status.type, 3); // SingleSelect
  assert.deepEqual(
    status.property.options.map((o) => o.name),
    ['监控中', '已下架', '采集失败', '已取消']
  );

  const snapshots = schema.find((t) => t.name === '采集记录');
  assert.ok(snapshots);
  const sNames = snapshots.fields.map((f) => f.field_name);
  for (const name of ['记录ID', '商品ID', '采集日期', '价格', '销量', '销量变化', '店铺已售', '店铺粉丝', '店铺评分']) {
    assert.ok(sNames.includes(name), `采集记录表缺字段 ${name}`);
  }
});

// ---------- 商品行字段映射 ----------

test('productToFields: ProductRaw + KPI → bitable fields', () => {
  const product = {
    skuId: '6ad4a5bfebaa4100015759b8',
    title: '测试商品',
    price: 39.9,
    originPrice: 49.9,
    sales: 4610,
    shopId: '68e9d04a407dfd00158f08b5',
    shopName: '和大白一起学的店',
    shopScore: 4.62,
    shopFans: 1774,
    shopTotalSales: 7931,
    images: ['https://mall-i2.xhscdn.com/a.jpg', 'https://mall-i2.xhscdn.com/b.jpg'],
  };
  const kpis = {
    latestSales: 4610,
    latestPrice: 39.9,
    recentDelta: 39,
    recentPeriodText: '2026-11-24 至 2026-11-25 · 跨1天',
    recentDeltaRatio: 0.01,
    dailyAvg: 39,
    delta7d: 372,
    delta14d: 835,
    delta30d: 0,
    totalGrowthPct: 0.01,
    monitoredDays: 1,
    snapshotCount: 2,
  };
  const now = 1764100000000;
  const fields = productToFields(product, kpis, { now });

  assert.equal(fields['商品ID'], '6ad4a5bfebaa4100015759b8');
  assert.equal(fields['商品链接'], 'https://www.xiaohongshu.com/goods-detail/6ad4a5bfebaa4100015759b8');
  assert.equal(fields['标题'], '测试商品');
  assert.equal(fields['商品图'], 'https://mall-i2.xhscdn.com/a.jpg'); // 首图
  assert.equal(fields['店铺名'], '和大白一起学的店');
  assert.equal(fields['价格'], 39.9);
  assert.equal(fields['原价'], 49.9);
  assert.equal(fields['最新销量'], 4610);
  assert.equal(fields['最近新增'], 39);
  assert.equal(fields['最近新增区间'], '2026-11-24 至 2026-11-25 · 跨1天');
  assert.equal(fields['近7天增量'], 372);
  assert.equal(fields['状态'], '监控中');
  assert.equal(fields['添加时间'], now); // ms 时间戳
  assert.equal(fields['最近更新'], now);
});

// ---------- 快照行字段映射 ----------

test('snapshotToFields: 快照 → bitable fields（采集日期为文本 YYYY-MM-DD）', () => {
  const snapshot = {
    skuId: '6ad4a5bfebaa4100015759b8',
    date: '2026-11-25',
    price: 26.8,
    sales: 7396,
    salesChange: 286,
    shopTotalSales: 16000,
    fans: 5338,
    score: 4.44,
  };
  const fields = snapshotToFields(snapshot);
  assert.equal(fields['记录ID'], '6ad4a5bfebaa4100015759b8-2026-11-25');
  assert.equal(fields['商品ID'], '6ad4a5bfebaa4100015759b8');
  assert.equal(fields['采集日期'], '2026-11-25');
  assert.equal(fields['价格'], 26.8);
  assert.equal(fields['销量'], 7396);
  assert.equal(fields['销量变化'], 286);
});

// ---------- 授权码鉴权（PersonalBaseToken，静态 Bearer） ----------

function makeMockClient(responses = [], extra = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const next = responses.shift() || { code: 0, data: {} };
    return {
      ok: true,
      json: async () => next,
    };
  };
  const client = new FeishuClient({
    baseAppToken: 'appToken123',
    personalBaseToken: 'pbToken456',
    fetchImpl,
    ...extra,
  });
  return { client, calls };
}

test('FeishuClient.api: 走 base-api.feishu.cn + Bearer 授权码', async () => {
  const { client, calls } = makeMockClient([{ code: 0, data: { items: [] } }]);
  await client.api('GET', '/tables?page_size=100');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://base-api.feishu.cn/open-apis/bitable/v1/apps/appToken123/tables?page_size=100');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer pbToken456');
});

test('FeishuClient.api: 非零 code 抛错并带 feishuCode', async () => {
  const { client } = makeMockClient([{ code: 1254301, msg: 'token invalid' }]);
  await assert.rejects(
    () => client.api('GET', '/tables'),
    (err) => err.feishuCode === 1254301 && /token invalid/.test(err.message)
  );
});

test('FeishuClient.assertConfigured: 缺授权码/appToken 报配置缺失', () => {
  const client = new FeishuClient({});
  assert.throws(() => client.assertConfigured(), /PERSONAL_BASE_TOKEN/);
});

// ---------- 真实 API 读回归一化：Text 字段返回 [{type:'text',text}] 段数组 ----------

test('FeishuClient.listRecords: 走 search 端点（真实 API 的 GET /records 返回全字符串值，search 才有正确类型）', async () => {
  const { client, calls } = makeMockClient(
    [{ code: 0, data: { items: [], has_more: false } }],
    { productsTableId: 'tblP' }
  );
  await client.listRecords('tblP');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.method, 'POST');
  assert.match(calls[0].url, /\/tables\/tblP\/records\/search\?page_size=500$/);
});

test('FeishuClient.listSnapshots: Text 段数组归一化为字符串（真实 API 行为）', async () => {
  const { client } = makeMockClient(
    [
      {
        code: 0,
        data: {
          items: [
            {
              record_id: 'rec1',
              fields: {
                记录ID: [{ type: 'text', text: 'sku123-2026-11-25' }],
                商品ID: [{ type: 'text', text: 'sku123' }],
                采集日期: [{ type: 'text', text: '2026-11-25' }],
                销量: 7419,
                价格: 26.8,
              },
            },
          ],
          has_more: false,
        },
      },
    ],
    { snapshotsTableId: 'tblS' }
  );
  const rows = await client.listSnapshots('sku123');
  assert.equal(rows[0].fields['采集日期'], '2026-11-25');
  assert.equal(rows[0].fields['记录ID'], 'sku123-2026-11-25');
  assert.equal(rows[0].fields['商品ID'], 'sku123');
  assert.equal(rows[0].fields['销量'], 7419, '数字字段保持数字');
});

test('FeishuClient.listProducts: Text 段数组归一化（商品ID/标题），单选保持字符串', async () => {
  const { client } = makeMockClient(
    [
      {
        code: 0,
        data: {
          items: [
            {
              record_id: 'recP',
              fields: {
                商品ID: [{ type: 'text', text: 'hex24value' }],
                标题: [
                  { type: 'text', text: '前半' },
                  { type: 'text', text: '后半' },
                ],
                状态: '监控中',
              },
            },
          ],
          has_more: false,
        },
      },
    ],
    { productsTableId: 'tblP' }
  );
  const rows = await client.listProducts();
  assert.equal(rows[0].fields['商品ID'], 'hex24value');
  assert.equal(rows[0].fields['标题'], '前半后半', '多段拼接');
  assert.equal(rows[0].fields['状态'], '监控中', '单选字段原样');
});
