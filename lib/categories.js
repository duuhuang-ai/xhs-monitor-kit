'use strict';

/**
 * 商品分类纯函数（「低粉爆款」「销量飙升」）——口径对齐选品库：
 * - 低粉爆款：店铺粉丝 1~999 且 商品总销量 ≥ 店铺粉丝 × 3
 * - 销量飙升：最近 14 天销量比前 14 天增长超过 10%，且最近 14 天日均销量超过 5
 *   （日均 > 5 ⇔ 近 14 天增量 > 70）
 * 两个分类都只对「监控中」商品生效；同一商品可同时命中多个分类。
 * 「前 14 天增量」= base(14) − base(28)，base 为锚点日 on-or-before 基准
 * （与 kpi.js 同一套日期语义）；监控不足 27 天（凑不满 28 天窗口）不判飙升。
 */

const { computeKpis, baseSalesAt } = require('./kpi.js');

const STATUS_MONITORING = '监控中';

/**
 * 低粉爆款：status==='监控中' && 1≤粉丝≤999 && 最新销量≥粉丝×3。
 * @param {object} fields 商品行 fields（含 状态/店铺粉丝/最新销量）
 * @returns {boolean}
 */
function isLowFanHit(fields) {
  if (!fields || fields['状态'] !== STATUS_MONITORING) return false;
  const fans = Number(fields['店铺粉丝']);
  const sales = Number(fields['最新销量']);
  if (!Number.isFinite(fans) || !Number.isFinite(sales)) return false;
  return fans >= 1 && fans <= 999 && sales >= fans * 3;
}

/**
 * 销量飙升：近 14 天增量比前 14 天增量增长 >10%，且近 14 天日均 >5。
 * @param {object} fields 商品行 fields（含 状态）
 * @param {Array} snapshots 快照数组（kpi 输入格式 [{date, sales, price}]）
 * @returns {boolean}
 */
function isRisingHit(fields, snapshots) {
  if (!fields || fields['状态'] !== STATUS_MONITORING) return false;
  const kpis = computeKpis(snapshots || []);
  if (kpis.monitoredDays < 27) return false; // 不足 28 天窗口，不做判断
  const recent14 = kpis.delta14d;
  if (!(recent14 > 70)) return false; // 日均 5 件 × 14 天
  const base14 = baseSalesAt(snapshots, 14);
  const base28 = baseSalesAt(snapshots, 28);
  if (base14 == null || base28 == null) return false;
  const prev14 = base14 - base28;
  if (prev14 > 0) return recent14 / prev14 - 1 > 0.10;
  return recent14 > 0; // 前 14 天无增长（持平/回落）→ 有增量即命中
}

/** 批量分类（store 视图用）：返回逐商品 { lowFan, rising } */
function classify(fields, snapshots) {
  return { lowFan: isLowFanHit(fields), rising: isRisingHit(fields, snapshots) };
}

module.exports = { isLowFanHit, isRisingHit, classify };
