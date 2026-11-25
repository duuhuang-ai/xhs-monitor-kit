'use strict';

/**
 * T3 真实冒烟：ensureTables + 幂等写入 + 回读验证（只跑一次，不入测试套件）
 * 用法：node scripts/smoke-feishu.js
 */
require('fs').readFileSync('.env', 'utf8').split('\n').forEach((line) => {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
});

const { FeishuClient, productToFields, snapshotToFields } = require('../lib/feishu.js');
const { fetchProduct } = require('../lib/xhs.js');

async function main() {
  const client = new FeishuClient();
  client.assertConfigured();
  console.log('[1] ensureTables …');
  const ids = await client.ensureTables();
  console.log('    tables:', JSON.stringify(ids));

  console.log('[2] fetchProduct 6ad4a5bfebaa4100015759b8 …');
  const product = await fetchProduct('6ad4a5bfebaa4100015759b8');
  console.log('    title:', product.title, '| price:', product.price, '| sales:', product.sales);

  const today = new Date().toISOString().slice(0, 10);
  const kpis = {
    latestSales: product.sales,
    recentDelta: 0,
    recentPeriodText: `${today} 至 ${today}`,
    recentDeltaRatio: 0,
    dailyAvg: product.sales,
    delta7d: product.sales,
    delta14d: product.sales,
    delta30d: product.sales,
    totalGrowthPct: 0,
    monitoredDays: 1,
  };

  console.log('[3] upsertProduct ×2（幂等） …');
  const fields = productToFields(product, kpis);
  const r1 = await client.upsertProduct(fields);
  const r2 = await client.upsertProduct({ ...fields, 标题: product.title });
  console.log('    record_id 1st:', r1, '| 2nd:', r2, '| 幂等=' + (r1 === r2));

  console.log('[4] upsertSnapshot ×2（同日幂等） …');
  const snap = snapshotToFields({
    skuId: product.skuId,
    date: today,
    price: product.price,
    sales: product.sales,
    salesChange: 0,
    shopTotalSales: product.shopTotalSales,
    fans: product.shopFans,
    score: product.shopScore,
  });
  const s1 = await client.upsertSnapshot(snap);
  const s2 = await client.upsertSnapshot(snap);
  console.log('    record_id 1st:', s1, '| 2nd:', s2, '| 幂等=' + (s1 === s2));

  console.log('[5] 回读验证 …');
  const products = await client.listProducts();
  console.log('    商品表记录数:', products.length, '| 首条字段数:', Object.keys(products[0]?.fields || {}).length);
  const snaps = await client.listSnapshots(product.skuId);
  console.log('    该商品快照数:', snaps.length);

  console.log('[6] ensureTables 再跑（复用不重建） …');
  const ids2 = await client.ensureTables();
  console.log('    tables:', JSON.stringify(ids2), '| 一致=' + (JSON.stringify(ids) === JSON.stringify(ids2)));

  console.log('SMOKE OK');
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err.message);
  process.exit(1);
});
