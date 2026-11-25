'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseBaseLink, buildEnvContent, mergeEnv } = require('../setup.js');

test('parseBaseLink: /base/ URL with query', () => {
  const r = parseBaseLink('https://yyy.feishu.cn/base/JJfMbh8JuaT8wSs6szPcuocZnCc?table=tblSx5MFId2d23Cv&view=vew4sqc9DV');
  assert.deepStrictEqual(r, { appToken: 'JJfMbh8JuaT8wSs6szPcuocZnCc' });
});

test('parseBaseLink: /base/ URL bare', () => {
  const r = parseBaseLink('https://yyy.feishu.cn/base/ABC123abc');
  assert.deepStrictEqual(r, { appToken: 'ABC123abc' });
});

test('parseBaseLink: bare token accepted', () => {
  const r = parseBaseLink('JJfMbh8JuaT8wSs6szPcuocZnCc');
  assert.deepStrictEqual(r, { appToken: 'JJfMbh8JuaT8wSs6szPcuocZnCc' });
});

test('parseBaseLink: /wiki/ URL rejected with guidance', () => {
  assert.throws(
    () => parseBaseLink('https://yyy.feishu.cn/wiki/XpT9wyaTuiFKvKk8MdIcPHZpnV5?table=tblA5HOjFZ06F5we'),
    (err) => /云盘/.test(err.message) && /wiki/.test(err.message)
  );
});

test('parseBaseLink: garbage rejected', () => {
  assert.throws(() => parseBaseLink('随便一段话'), /无法识别/);
});

test('parseBaseLink: empty token rejected', () => {
  assert.throws(() => parseBaseLink('https://yyy.feishu.cn/base/'), /无法识别/);
});

test('parseBaseLink: whitespace trimmed', () => {
  const r = parseBaseLink('  https://yyy.feishu.cn/base/Tok123  \n');
  assert.deepStrictEqual(r, { appToken: 'Tok123' });
});

test('buildEnvContent: contains all required keys', () => {
  const content = buildEnvContent({
    personalBaseToken: 'pt-abc',
    baseAppToken: 'AppT',
    productsTableId: 'tblP',
    snapshotsTableId: 'tblS',
  });
  for (const key of ['PERSONAL_BASE_TOKEN', 'BASE_APP_TOKEN', 'TABLE_PRODUCTS_ID', 'TABLE_SNAPSHOTS_ID', 'PORT', 'DAILY_HOUR']) {
    assert.ok(content.includes(key + '='), `missing ${key}`);
  }
});

test('mergeEnv: existing unknown keys preserved, known keys overridden', () => {
  const existing = 'PERSONAL_BASE_TOKEN=old\nPORT=7777\nCUSTOM_KEY=keepme\n';
  const merged = mergeEnv(existing, { PERSONAL_BASE_TOKEN: 'new', BASE_APP_TOKEN: 'AppT' });
  assert.ok(merged.includes('PERSONAL_BASE_TOKEN=new'));
  assert.ok(!merged.includes('PERSONAL_BASE_TOKEN=old'));
  assert.ok(merged.includes('PORT=7777'));
  assert.ok(merged.includes('CUSTOM_KEY=keepme'));
  assert.ok(merged.includes('BASE_APP_TOKEN=AppT'));
});
