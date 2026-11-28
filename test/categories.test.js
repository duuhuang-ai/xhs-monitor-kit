'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isLowFanHit, isRisingHit, classify } = require('../lib/categories.js');

const F = (o = {}) => ({ 状态: '监控中', 店铺粉丝: 386, 最新销量: 2100, ...o });
const D = (date, sales) => ({ date, sales, price: 26.8 });

/** 生成 days 个连续日快照（线性 ramp，首尾含）；dayOffset 控制起始日（第几天，0 起） */
function ramp(start, end, days, dayOffset = 0, startDate = '2026-10-30') {
  const d0 = Date.parse(`${startDate}T00:00:00Z`) + dayOffset * 86400000;
  const out = [];
  for (let i = 0; i < days; i++) {
    const dt = new Date(d0 + i * 86400000);
    const s = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    out.push(D(s, Math.round(start + (end - start) * (i / (days - 1)))));
  }
  return out;
}

// ---------- 低粉爆款 ----------

test('低粉爆款：粉丝 386 · 销量 2100（≥1158）→ 命中', () => {
  assert.equal(isLowFanHit(F()), true);
});

test('低粉爆款：粉丝 300 · 销量 850（差 50）→ 不命中', () => {
  assert.equal(isLowFanHit(F({ 店铺粉丝: 300, 最新销量: 850 })), false);
});

test('低粉爆款：粉丝 ≥1000 → 不命中（无论销量）', () => {
  assert.equal(isLowFanHit(F({ 店铺粉丝: 1000, 最新销量: 999999 })), false);
});

test('低粉爆款：边界 999/2997 命中，999/2996 不命中', () => {
  assert.equal(isLowFanHit(F({ 店铺粉丝: 999, 最新销量: 2997 })), true);
  assert.equal(isLowFanHit(F({ 店铺粉丝: 999, 最新销量: 2996 })), false);
});

test('低粉爆款：粉丝 1 · 销量 3 → 命中（最小整数解）', () => {
  assert.equal(isLowFanHit(F({ 店铺粉丝: 1, 最新销量: 3 })), true);
});

test('低粉爆款：粉丝 0 / 缺字段 → 不命中', () => {
  assert.equal(isLowFanHit(F({ 店铺粉丝: 0, 最新销量: 9999 })), false);
  assert.equal(isLowFanHit({ 状态: '监控中' }), false);
  assert.equal(isLowFanHit(null), false);
});

test('低粉爆款：状态非「监控中」→ 不命中（采集失败/已下架不计数）', () => {
  assert.equal(isLowFanHit(F({ 状态: '采集失败' })), false);
  assert.equal(isLowFanHit(F({ 状态: '已下架' })), false);
});

// ---------- 销量飙升 ----------

/** 28 个连续日：前 15 点 2420→2740（第 1-15 天），后 14 点 2740→3110（第 15-28 天，起点重复由 slice 去掉） */
function risingSeries() {
  const a = ramp(2420, 2740, 15);
  const b = ramp(2740, 3110, 14, 14).slice(1);
  return a.concat(b);
}

test('销量飙升：+15.6%（370/320）· 日均 26.4 → 命中', () => {
  const snaps = risingSeries();
  assert.equal(snaps.length, 28); // 27 天监控跨度
  assert.equal(isRisingHit(F(), snaps), true);
});

test('销量飙升：线性匀速（增幅 ≈0）→ 不命中', () => {
  assert.equal(isRisingHit(F(), ramp(2420, 3110, 28)), false);
});

test('销量飙升：日均 ≤5（近14增量 ≤70）→ 不命中', () => {
  assert.equal(isRisingHit(F(), ramp(2400, 2460, 28)), false);
});

test('销量飙升：监控不足 27 天 → 不命中（凑不满 28 天窗口）', () => {
  assert.equal(isRisingHit(F(), ramp(2400, 3110, 20)), false);
});

test('销量飙升：前 14 天持平（prev=0）· 近 14 有增量 → 命中', () => {
  const snaps = ramp(2000, 2000, 15).concat(ramp(2000, 2100, 14, 14).slice(1));
  assert.equal(isRisingHit(F(), snaps), true);
});

test('销量飙升：前 14 天回落（prev<0）· 近 14 反弹 → 命中', () => {
  const snaps = ramp(2200, 2000, 15).concat(ramp(2000, 2200, 14, 14).slice(1));
  assert.equal(isRisingHit(F(), snaps), true);
});

test('销量飙升：状态非「监控中」/ 空快照 → 不命中', () => {
  assert.equal(isRisingHit(F({ 状态: '采集失败' }), risingSeries()), false);
  assert.equal(isRisingHit(F(), []), false);
  assert.equal(isRisingHit(F(), null), false);
});

// ---------- classify（视图聚合） ----------

test('classify：两分类可同时命中，互不干扰', () => {
  const snaps = risingSeries();
  const both = classify(F({ 店铺粉丝: 386, 最新销量: 3110 }), snaps);
  assert.deepEqual(both, { lowFan: true, rising: true }); // 3110 ≥ 386×3=1158

  const neither = classify({ 状态: '已取消', 店铺粉丝: 500, 最新销量: 5000 }, snaps);
  assert.deepEqual(neither, { lowFan: false, rising: false });
});
