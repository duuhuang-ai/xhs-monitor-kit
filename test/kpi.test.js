'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeKpis, buildSparkline, deltaSinceDays } = require('../lib/kpi.js');

const D = (s, sales, extra = {}) => ({
  date: s,
  sales,
  price: 26.8,
  shopTotalSales: 16000,
  fans: 5335,
  score: 4.44,
  ...extra,
});

// ---------- 单点 ----------

test('单条快照：recentDelta/delta*/日均/增幅 全为 0，不 NaN', () => {
  const k = computeKpis([D('2026-11-25', 100)]);
  assert.equal(k.latestSales, 100);
  assert.equal(k.latestPrice, 26.8);
  assert.equal(k.recentDelta, 0);
  assert.equal(k.recentDeltaRatio, 0);
  assert.equal(k.dailyAvg, 0);
  assert.equal(k.delta7d, 0);
  assert.equal(k.delta14d, 0);
  assert.equal(k.delta30d, 0);
  assert.equal(k.totalGrowthPct, 0);
  assert.equal(k.monitoredDays, 0);
  assert.equal(k.snapshotCount, 1);
  assert.equal(k.recentPeriodText, '');
});

test('空数组：安全返回全 0', () => {
  const k = computeKpis([]);
  assert.equal(k.latestSales, 0);
  assert.equal(k.snapshotCount, 0);
  assert.equal(k.delta7d, 0);
  assert.ok(Number.isFinite(k.dailyAvg));
});

// ---------- 连续 7 天（手算期望） ----------

test('连续 7 天：手算期望值全断言', () => {
  const sales = [100, 120, 150, 160, 180, 200, 220];
  const dates = ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'];
  const snaps = dates.map((d, i) => D(d, sales[i]));
  const k = computeKpis(snaps);

  assert.equal(k.latestSales, 220);
  assert.equal(k.recentDelta, 20); // 220 - 200
  assert.equal(k.recentDeltaRatio, 0.09); // 20/220 保留两位
  assert.equal(k.recentPeriodText, '2026-11-24 至 2026-11-25 · 跨1天');
  assert.equal(k.delta7d, 120); // 220 - 100（11-19 恰在 7 天窗口起点）
  assert.equal(k.delta14d, 120); // 无更早数据 → 取首条
  assert.equal(k.delta30d, 120);
  assert.equal(k.dailyAvg, 20); // (220-100)/6
  assert.equal(k.totalGrowthPct, 1.2); // (220-100)/100
  assert.equal(k.monitoredDays, 6);
  assert.equal(k.snapshotCount, 7);
});

// ---------- 日期空洞 ----------

test('跳日空洞 day1/day2/day5：delta 取窗口内或之前最近一条，不 NaN', () => {
  const snaps = [D('2026-11-19', 100), D('2026-11-20', 110), D('2026-11-23', 150)];
  const k = computeKpis(snaps);

  assert.equal(k.recentDelta, 40); // 150 - 110（上一不同日期）
  assert.equal(k.recentPeriodText, '2026-11-20 至 2026-11-23 · 跨3天');
  // deltaSinceDays(snapshots, 3)：目标日 11-21，取 11-20 → 150-110
  assert.equal(deltaSinceDays(snaps, 3), 40);
  // delta7d：窗口早于首条 → 取首条 100 → 50
  assert.equal(k.delta7d, 50);
  assert.equal(k.dailyAvg, 12.5); // (150-100)/4
  assert.equal(k.monitoredDays, 4);
  assert.ok(Number.isFinite(k.recentDeltaRatio));
});

test('同日期重复快照：保留最后一条', () => {
  const snaps = [
    D('2026-11-24', 200),
    D('2026-11-25', 210),
    D('2026-11-25', 220), // 同日重采（幂等漏网）
  ];
  const k = computeKpis(snaps);
  assert.equal(k.latestSales, 220);
  assert.equal(k.recentDelta, 20); // 220 - 200，同日不参与「上一不同日期」
  assert.equal(k.snapshotCount, 2); // 去重后的序列条数（KPI 基于去重序列）
});

// ---------- 大数（万位约数来源） ----------

test('万位约数输入：无精度问题', () => {
  const snaps = [D('2026-10-26', 5335), D('2026-11-25', 16000)];
  const k = computeKpis(snaps);
  assert.equal(k.latestSales, 16000);
  assert.equal(k.delta30d, 10665);
  assert.equal(k.dailyAvg, 355.5); // 10665/30（10-26 → 11-25 共 30 天）
});

// ---------- buildSparkline ----------

test('buildSparkline: days=30 取全部点；days=3 取最后窗口', () => {
  const dates = ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'];
  const snaps = dates.map((d, i) => D(d, 100 + i * 10));

  const full = buildSparkline(snaps, 30);
  assert.equal(full.length, 7);
  assert.deepEqual(full[0], { date: '2026-11-19', sales: 100 });

  const last3 = buildSparkline(snaps, 3);
  assert.equal(last3.length, 3);
  assert.deepEqual(last3.map((p) => p.date), ['2026-11-23', '2026-11-24', '2026-11-25']);
});

test('buildSparkline: 空输入 → 空数组', () => {
  assert.deepEqual(buildSparkline([], 30), []);
});
