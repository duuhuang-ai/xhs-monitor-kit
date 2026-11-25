'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCnNumber, parseInput } = require('../lib/xhs.js');

// ---------- parseCnNumber ----------

test('parseCnNumber: "已售 1.6万" → 16000', () => {
  assert.equal(parseCnNumber('已售 1.6万'), 16000);
});

test('parseCnNumber: "粉丝数 5335" → 5335', () => {
  assert.equal(parseCnNumber('粉丝数 5335'), 5335);
});

test('parseCnNumber: "已售7931" → 7931', () => {
  assert.equal(parseCnNumber('已售7931'), 7931);
});

test('parseCnNumber: "4.2万" → 42000', () => {
  assert.equal(parseCnNumber('4.2万'), 42000);
});

test('parseCnNumber: "已售 9800+" → 9800', () => {
  assert.equal(parseCnNumber('已售 9800+'), 9800);
});

test('parseCnNumber: "abc" → null', () => {
  assert.equal(parseCnNumber('abc'), null);
});

test('parseCnNumber: "" → null', () => {
  assert.equal(parseCnNumber(''), null);
});

// ---------- parseInput ----------

test('parseInput: goods 链接', () => {
  const r = parseInput('https://www.xiaohongshu.com/goods/6ad4a5bfebaa4100015759b8');
  assert.deepEqual(r.skuIds, ['6ad4a5bfebaa4100015759b8']);
  assert.deepEqual(r.errors, []);
});

test('parseInput: goods-detail 链接', () => {
  const r = parseInput('https://www.xiaohongshu.com/goods-detail/6a186abd818cb80001d8d08b?xsec_token=abc');
  assert.deepEqual(r.skuIds, ['6a186abd818cb80001d8d08b']);
  assert.deepEqual(r.errors, []);
});

test('parseInput: 裸 24 位 hex', () => {
  const r = parseInput('6a02da265a83230001a7bd03');
  assert.deepEqual(r.skuIds, ['6a02da265a83230001a7bd03']);
  assert.deepEqual(r.errors, []);
});

test('parseInput: 多行混合（2 好 1 坏）', () => {
  const r = parseInput([
    'https://www.xiaohongshu.com/goods/6ad4a5bfebaa4100015759b8',
    '随便一句话',
    'https://www.xiaohongshu.com/goods-detail/6a186abd818cb80001d8d08b',
  ].join('\n'));
  assert.deepEqual(r.skuIds, ['6ad4a5bfebaa4100015759b8', '6a186abd818cb80001d8d08b']);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].input, '随便一句话');
  assert.ok(r.errors[0].reason.length > 0);
});

test('parseInput: 分享文案含链接', () => {
  const r = parseInput('14 27全新大小作文速成模板 😊 #学霸笔记～ https://www.xiaohongshu.com/goods/6ad4a5bfebaa4100015759b8?xsec_token=xx&xsec_source=app_share');
  assert.deepEqual(r.skuIds, ['6ad4a5bfebaa4100015759b8']);
  assert.deepEqual(r.errors, []);
});

test('parseInput: 店铺链接 user/profile 拒绝', () => {
  const r = parseInput('https://www.xiaohongshu.com/user/profile/5ff0e6410000000001008bd0');
  assert.deepEqual(r.skuIds, []);
  assert.equal(r.errors.length, 1);
  assert.ok(r.errors[0].reason.includes('店铺'));
});

test('parseInput: mall 店铺页拒绝', () => {
  const r = parseInput('https://mall.xiaohongshu.com/store/68e9d04a407dfd00158f08b5');
  assert.deepEqual(r.skuIds, []);
  assert.equal(r.errors.length, 1);
  assert.ok(r.errors[0].reason.includes('店铺'));
});

test('parseInput: 空行忽略', () => {
  const r = parseInput('\n\nhttps://www.xiaohongshu.com/goods/6ad4a5bfebaa4100015759b8\n  \n');
  assert.deepEqual(r.skuIds, ['6ad4a5bfebaa4100015759b8']);
  assert.deepEqual(r.errors, []);
});

test('parseInput: 垃圾文本拒绝', () => {
  const r = parseInput('hello world 12345');
  assert.deepEqual(r.skuIds, []);
  assert.equal(r.errors.length, 1);
});

test('parseInput: 同一 skuId 去重', () => {
  const r = parseInput([
    'https://www.xiaohongshu.com/goods/6ad4a5bfebaa4100015759b8',
    '6ad4a5bfebaa4100015759b8',
  ].join('\n'));
  assert.deepEqual(r.skuIds, ['6ad4a5bfebaa4100015759b8']);
});
