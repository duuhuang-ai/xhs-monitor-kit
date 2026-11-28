'use strict';

/**
 * 查询薄封装（server 路由用）。
 * - getProductsView: 商品行 + 每商品 30 天 sparkline（快照表一次全量拉取后本地分组，避免 N+1 请求）
 * - getHistory: 单商品快照窗口 + 全量 KPI（与 collector 同一套 computeKpis，单一事实来源）
 */

const { computeKpis, buildSparkline } = require('./kpi.js');
const { isLowFanHit, isRisingHit } = require('./categories.js');

function toKpiInput(records) {
  return records.map((r) => ({
    date: r.fields['采集日期'],
    sales: r.fields['销量'],
    price: r.fields['价格'],
  }));
}

/** 历史记录条目（趋势弹窗的表格与折线用） */
function toHistoryItem(r) {
  const f = r.fields;
  return {
    date: f['采集日期'],
    price: f['价格'],
    sales: f['销量'],
    salesChange: f['销量变化'],
    fans: f['店铺粉丝'],
    score: f['店铺评分'],
  };
}

async function getProductsView(feishu) {
  const products = await feishu.listProducts();
  let allSnapshots = [];
  try {
    allSnapshots = await feishu.listRecords(feishu.snapshotsTableId);
  } catch {
    /* 快照表尚未建成（全新 Base）→ 空 sparkline */
  }
  const bySku = new Map();
  for (const r of allSnapshots) {
    const sku = r.fields['商品ID'];
    if (!bySku.has(sku)) bySku.set(sku, []);
    bySku.get(sku).push(r);
  }
  return products.map((r) => {
    const kpiInput = toKpiInput(bySku.get(r.fields['商品ID']) || []);
    return {
      ...r.fields,
      sparkline30d: buildSparkline(kpiInput, 30),
      lowFanHit: isLowFanHit(r.fields),
      risingHit: isRisingHit(r.fields, kpiInput),
    };
  });
}

/**
 * @param {number} days 窗口（趋势图范围），快照列表截尾；KPI 始终全量计算
 */
async function getHistory(feishu, skuId, days = 90) {
  const records = await feishu.listSnapshots(skuId);
  const kpis = computeKpis(toKpiInput(records));
  const snapshots = records
    .map(toHistoryItem)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-days);
  return { snapshots, kpis };
}

module.exports = { getProductsView, getHistory };
