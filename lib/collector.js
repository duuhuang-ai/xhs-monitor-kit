'use strict';

/**
 * 采集编排器（Task 5）。
 * - runCollection: 每日一轮——列商品 → 逐个采集 → 写当日快照 → 重算 KPI 回写商品行
 * - addProduct: 添加商品（粘贴商品链接/文案/SKU ID，多行混合）→ 建行 + 当日首条快照
 * - 状态机：监控中 / 已下架(602, 终态) / 采集失败(网络, 可恢复) / 已取消
 *   采集范围 = 监控中 + 采集失败（已下架、已取消 停止采集；成功后自动恢复监控中）
 * - 幂等：同日重跑只更新不重建；「添加时间」只在创建时写入，更新永不覆盖
 *   「销量变化」基准 = 今天之前的最近一条快照（同日重跑不归零）
 */

const fs = require('node:fs');
const path = require('node:path');

const { parseInput, fetchProduct, XhsProductNotFoundError } = require('./xhs.js');
const { computeKpis } = require('./kpi.js');
const {
  FeishuClient,
  productToFields,
  snapshotToFields,
  cleanFields,
} = require('./feishu.js');

const STATUS = {
  MONITORING: '监控中',
  DELISTED: '已下架',
  FAILED: '采集失败',
  CANCELLED: '已取消',
};

/** 允许采集的状态（已下架=终态，已取消=用户主动停止） */
const COLLECTABLE = new Set([STATUS.MONITORING, STATUS.FAILED]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function todayStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 日志：logFile=null 关闭；undefined → logs/collect-<今日>.log；字符串 → 指定文件 */
function makeLogger(logFile, today) {
  if (logFile === null) return () => {};
  const file = logFile || path.join('logs', `collect-${today}.log`);
  let dirReady = false;
  return (msg) => {
    try {
      if (!dirReady) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        dirReady = true;
      }
      fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
    } catch {
      /* 日志失败不中断采集 */
    }
  };
}

/** feishu 记录 fields → kpi 输入 */
function toKpiInput(records) {
  return records.map((r) => ({
    date: r.fields['采集日期'],
    sales: r.fields['销量'],
    price: r.fields['价格'],
  }));
}

/**
 * 采集一个商品并写回：当日快照（幂等） + KPI 重算回写商品行。
 * @param {object} p ProductRaw（来自 fetchProduct）
 * @param {boolean} update 商品行已存在 → 剔除「添加时间」防覆盖
 */
async function writeDailyData(feishu, p, today, { update }) {
  const prior = (await feishu.listSnapshots(p.skuId))
    .map((r) => r.fields)
    .filter((f) => f['采集日期'] && f['采集日期'] < today) // 今天之前的才算"昨日基准"
    .sort((a, b) => (a['采集日期'] < b['采集日期'] ? -1 : 1));
  const prevSales = prior.length ? prior[prior.length - 1]['销量'] : null;

  const snapshot = {
    skuId: p.skuId,
    date: today,
    price: p.price,
    sales: p.sales,
    salesChange: prevSales != null ? p.sales - prevSales : 0,
    shopTotalSales: p.shopTotalSales,
    fans: p.shopFans,
    score: p.shopScore,
  };
  await feishu.upsertSnapshot(snapshotToFields(snapshot));

  // KPI 以全部快照（含刚写入的今天）重算——单一事实来源，server 端同逻辑复算
  const kpis = computeKpis(toKpiInput(await feishu.listSnapshots(p.skuId)));
  const fields = productToFields(p, kpis, { status: STATUS.MONITORING });
  if (update) delete fields['添加时间'];
  await feishu.upsertProduct(cleanFields(fields));
}

/**
 * 每日采集一轮。
 * @param {object} opts { feishu?, fetchProductImpl?, onlySku?(string|string[]),
 *   intervalMs?=1500, logFile?(null|path), today?('YYYY-MM-DD') }
 * @returns {object} { okCount, failedCount, total, errors: [{skuId, reason}], collectedAt }
 */
async function runCollection(opts = {}) {
  const feishu = opts.feishu || new FeishuClient();
  const fetchProductImpl = opts.fetchProductImpl || fetchProduct;
  const intervalMs = opts.intervalMs ?? 1500;
  const today = opts.today || todayStr();
  const log = makeLogger('logFile' in opts ? opts.logFile : undefined, today);

  const onlySet = opts.onlySku
    ? new Set(Array.isArray(opts.onlySku) ? opts.onlySku : [opts.onlySku])
    : null;

  const targets = (await feishu.listProducts()).filter((r) => {
    const { 状态: status, 商品ID: skuId } = r.fields;
    if (!COLLECTABLE.has(status)) return false; // 已下架/已取消/空 → 跳过
    if (onlySet && !onlySet.has(skuId)) return false;
    return true;
  });

  const summary = {
    okCount: 0,
    failedCount: 0,
    total: targets.length,
    errors: [],
    collectedAt: new Date().toISOString(),
  };
  log(`开始采集：${targets.length} 个商品`);

  for (let i = 0; i < targets.length; i++) {
    const skuId = targets[i].fields['商品ID'];
    try {
      const product = await fetchProductImpl(skuId);
      await writeDailyData(feishu, product, today, { update: true });
      summary.okCount++;
      log(`✓ ${skuId} ${product.title} 销量=${product.sales}`);
    } catch (err) {
      if (err instanceof XhsProductNotFoundError) {
        await feishu.updateProductStatus(skuId, STATUS.DELISTED);
        summary.errors.push({ skuId, reason: '商品已下架或不存在' });
        log(`✖ ${skuId} 已下架`);
      } else {
        await feishu.updateProductStatus(skuId, STATUS.FAILED);
        summary.errors.push({ skuId, reason: `采集失败：${err.message}` });
        log(`✖ ${skuId} 采集失败 ${err.message}`);
      }
      summary.failedCount++;
    }
    if (intervalMs > 0 && i < targets.length - 1) await sleep(intervalMs);
  }

  log(`采集完成：成功 ${summary.okCount}，失败 ${summary.failedCount}`);
  return summary;
}

/**
 * 添加商品（输入=多行文本：商品链接 / 分享文案 / SKU ID）。
 * @returns {object} { results: [{ input, skuId?, ok, reason? }] }
 */
async function addProduct(feishu, input, opts = {}) {
  const fetchProductImpl = opts.fetchProductImpl || fetchProduct;
  const intervalMs = opts.intervalMs ?? 800;
  const today = opts.today || todayStr();
  const log = makeLogger('logFile' in opts ? opts.logFile : undefined, today);

  const { skuIds, errors } = parseInput(input);
  const results = errors.map((e) => ({ input: e.input, ok: false, reason: e.reason }));

  const existingSkus = new Set(
    (await feishu.listProducts()).map((r) => r.fields['商品ID'])
  );

  for (let i = 0; i < skuIds.length; i++) {
    const skuId = skuIds[i];
    try {
      const product = await fetchProductImpl(skuId);
      await writeDailyData(feishu, product, today, {
        update: existingSkus.has(skuId),
      });
      results.push({ input: skuId, skuId, ok: true });
      log(`+ ${skuId} ${product.title}`);
    } catch (err) {
      if (err instanceof XhsProductNotFoundError) {
        results.push({
          input: skuId,
          skuId,
          ok: false,
          reason: '商品已下架或不存在',
        });
      } else {
        results.push({
          input: skuId,
          skuId,
          ok: false,
          reason: `采集失败：${err.message}`,
        });
      }
      log(`✖ ${skuId} 添加失败：${err.message}`);
    }
    if (intervalMs > 0 && i < skuIds.length - 1) await sleep(intervalMs);
  }

  return { results };
}

module.exports = { runCollection, addProduct, writeDailyData, STATUS, todayStr };
