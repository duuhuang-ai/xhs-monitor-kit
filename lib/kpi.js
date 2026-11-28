'use strict';

/**
 * 快照分析纯函数（唯一 KPI 实现处，server 与 collector 共用）。
 * 语义（详见 docs/plans/2026-11-25-xhs-monitor-kit.md「KPI 语义」节）：
 * - 输入按日期升序排序；同日期重复快照保留最后一条
 * - 锚点 = 最后一条快照日期（不依赖系统时钟，离线可复算）
 * - 近 K 天增量 = 最新销量 −（锚点 − (K−1) 天）当天或之前最近一条的销量；无更早数据取首条
 * - 日期空洞直接跳过，不假设连续采样
 */

const MS_PER_DAY = 86400000;

function parseDate(dateStr) {
  // 'YYYY-MM-DD' → UTC 毫秒（避免时区影响日期差计算）
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function diffDays(aMs, bMs) {
  return Math.round((bMs - aMs) / MS_PER_DAY);
}

/** 排序 + 同日去重（保留最后一条） */
function normalize(snapshots) {
  const withMs = snapshots
    .map((s) => ({ ...s, ms: parseDate(s.date) }))
    .filter((s) => s.ms !== null && Number.isFinite(s.sales));
  withMs.sort((a, b) => (a.ms - b.ms) || 0);
  const out = [];
  for (const s of withMs) {
    if (out.length && out[out.length - 1].ms === s.ms) {
      out[out.length - 1] = s; // 同日重采覆盖
    } else {
      out.push(s);
    }
  }
  return out;
}

/** 找 targetMs 当天或之前最近一条；找不到返回首条（语义：无更早数据取首条） */
function snapshotOnOrBefore(sorted, targetMs) {
  let found = null;
  for (const s of sorted) {
    if (s.ms <= targetMs) found = s;
    else break;
  }
  return found || sorted[0];
}

/** 近 K 天增量（导出供测试与复用） */
function deltaSinceDays(snapshots, days) {
  const sorted = normalize(snapshots);
  if (sorted.length === 0) return 0;
  const anchor = sorted[sorted.length - 1];
  const target = anchor.ms - (days - 1) * MS_PER_DAY;
  const base = snapshotOnOrBefore(sorted, target);
  return anchor.sales - base.sales;
}

/** 锚点往前 days 天窗口起点的基准销量（on-or-before 语义；导出供「前 14 天」窗口复用） */
function baseSalesAt(snapshots, days) {
  const sorted = normalize(snapshots);
  if (sorted.length === 0) return null;
  const anchor = sorted[sorted.length - 1];
  const base = snapshotOnOrBefore(sorted, anchor.ms - (days - 1) * MS_PER_DAY);
  return base.sales;
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

/**
 * computeKpis(snapshots) → KPI 汇总。
 * 返回 {latestSales, latestPrice, recentDelta, recentPeriodText,
 *        recentDeltaRatio, dailyAvg, delta7d, delta14d, delta30d,
 *        totalGrowthPct, monitoredDays, snapshotCount}
 */
function computeKpis(snapshots) {
  const sorted = normalize(snapshots);
  const empty = {
    latestSales: 0,
    latestPrice: null,
    recentDelta: 0,
    recentPeriodText: '',
    recentDeltaRatio: 0,
    dailyAvg: 0,
    delta7d: 0,
    delta14d: 0,
    delta30d: 0,
    totalGrowthPct: 0,
    monitoredDays: 0,
    snapshotCount: 0,
  };
  if (sorted.length === 0) return empty;

  const latest = sorted[sorted.length - 1];
  const first = sorted[0];
  const monitoredDays = diffDays(first.ms, latest.ms);

  // 最近新增：与上一条不同日期的销量差
  let prev = null;
  for (let i = sorted.length - 2; i >= 0; i--) {
    if (sorted[i].ms < latest.ms) {
      prev = sorted[i];
      break;
    }
  }
  const recentDelta = prev ? latest.sales - prev.sales : 0;
  const recentPeriodText = prev
    ? `${prev.date} 至 ${latest.date} · 跨${diffDays(prev.ms, latest.ms)}天`
    : '';

  const totalDelta = latest.sales - first.sales;
  return {
    latestSales: latest.sales,
    latestPrice: latest.price ?? null,
    recentDelta,
    recentPeriodText,
    recentDeltaRatio: latest.sales > 0 ? round2(recentDelta / latest.sales) : 0,
    dailyAvg: monitoredDays > 0 ? round2(totalDelta / monitoredDays) : 0,
    delta7d: deltaSinceDays(snapshots, 7),
    delta14d: deltaSinceDays(snapshots, 14),
    delta30d: deltaSinceDays(snapshots, 30),
    totalGrowthPct: first.sales > 0 ? round2(totalDelta / first.sales) : 0,
    monitoredDays,
    snapshotCount: sorted.length,
  };
}

/** 趋势 sparkline：锚点往前 days 天窗口内的 {date, sales} 序列 */
function buildSparkline(snapshots, days) {
  const sorted = normalize(snapshots);
  if (sorted.length === 0) return [];
  const anchor = sorted[sorted.length - 1];
  const windowStart = anchor.ms - (days - 1) * MS_PER_DAY;
  return sorted
    .filter((s) => s.ms >= windowStart)
    .map((s) => ({ date: s.date, sales: s.sales }));
}

module.exports = { computeKpis, buildSparkline, deltaSinceDays, baseSalesAt };
