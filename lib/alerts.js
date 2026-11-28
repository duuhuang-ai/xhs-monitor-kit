'use strict';

/**
 * 销量提醒引擎（对齐选品库「一次仅一个条件」语义 + 飞书自定义机器人 Webhook）。
 * - 设置与提醒状态存 alerts.json：{ settings: {enabled, webhookUrl, metric, threshold},
 *   fired: { <商品ID>: {metric, value, at} } }（gitignore，与 state.json 同级）
 * - 每轮采集后评估全部「监控中」商品（指标直接读商品行 KPI 字段，不重拉快照）：
 *   命中 → 发 Webhook；发送成功记 fired 防重复轰炸，失败不记（下轮自动重试）；
 *   当前值跌破阈值 → 清 fired（回升可再次触发）；修改设置 → 清空 fired。
 * - 提醒以飞书卡片 2.0（msg_type=interactive）推送：红色「销量提醒」标题 + 商品名副标题、
 *   触发条件与当前值（红字）、日均·近14·近30 辅助指标、「查看商品」按钮。
 */

const fs = require('node:fs');
const path = require('node:path');

const { GOODS_LINK } = require('./xhs.js');

const DEFAULT_ALERTS_FILE = path.resolve(__dirname, '..', 'alerts.json');

/** 单一条件：指标（读商品行字段）→ 展示名 */
const METRICS = {
  yesterdaySales: { label: '昨日销量', field: '最近新增' },
  dailyAvg: { label: '日均增量', field: '日均销量' },
  growth7d: { label: '近 7 天增量', field: '近7天增量' },
  growth14d: { label: '近 14 天增量', field: '近14天增量' },
  growth30d: { label: '近 30 天增量', field: '近30天增量' },
};

const DEFAULT_SETTINGS = { enabled: false, webhookUrl: '', metric: 'growth7d', threshold: 100 };

const WEBHOOK_PATTERN =
  /^https:\/\/(open\.feishu\.cn|open\.larksuite\.com)\/open-apis\/bot\/v2\/hook\/[\w-]+$/;

const STATUS_MONITORING = '监控中';

// ---------- 持久化 ----------

/** 读 alerts.json（缺失/损坏 → 默认值，不抛错） */
function loadAlerts(file = DEFAULT_ALERTS_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
    const fired = raw.fired && typeof raw.fired === 'object' && !Array.isArray(raw.fired) ? raw.fired : {};
    return { settings, fired };
  } catch {
    return { settings: { ...DEFAULT_SETTINGS }, fired: {} };
  }
}

function saveAlerts(file, alerts) {
  fs.writeFileSync(file, JSON.stringify(alerts, null, 2));
}

// ---------- 设置校验与更新 ----------

/**
 * 校验并归一化设置（enabled=true 时 Webhook 必填且须为飞书机器人地址）。
 * @returns {{ok: true, settings}} | {{ok: false, error}}
 */
function validateSettings(input = {}) {
  const enabled = input.enabled === true;
  const webhookUrl = String(input.webhookUrl || '').trim();
  const metric = String(input.metric || '');
  const threshold = Number(input.threshold);
  if (enabled && !WEBHOOK_PATTERN.test(webhookUrl)) {
    return {
      ok: false,
      error: 'Webhook 地址不合法：需为飞书自定义机器人地址（https://open.feishu.cn/open-apis/bot/v2/hook/…）',
    };
  }
  if (!METRICS[metric]) {
    return { ok: false, error: `提醒指标必须是：${Object.keys(METRICS).join(' / ')}` };
  }
  if (!Number.isInteger(threshold) || threshold <= 0) {
    return { ok: false, error: '提醒阈值需为正整数（件）' };
  }
  return { ok: true, settings: { enabled, webhookUrl, metric, threshold } };
}

/** 保存新设置（清空 fired：设置变更后允许新一轮触发） */
function updateSettings(file, input) {
  const v = validateSettings(input);
  if (!v.ok) return v;
  const alerts = loadAlerts(file);
  alerts.settings = v.settings;
  alerts.fired = {};
  saveAlerts(file, alerts);
  return { ok: true, settings: v.settings };
}

// ---------- 评估 ----------

function metricValue(fields, metric) {
  const m = METRICS[metric];
  if (!m) return null;
  const v = fields ? fields[m.field] : undefined;
  return Number.isFinite(v) ? v : null;
}

/** 命中判定：返回当前指标值（达标），未命中/不适用 → null */
function isHit(fields, settings) {
  if (!settings || !settings.enabled) return null;
  if (!fields || fields['状态'] !== STATUS_MONITORING) return null;
  const v = metricValue(fields, settings.metric);
  if (v == null || v < settings.threshold) return null;
  return v;
}

// ---------- 消息与发送 ----------

function productUrl(fields) {
  return fields['商品链接'] || (fields['商品ID'] ? GOODS_LINK(fields['商品ID']) : '');
}

function md(content, textSize) {
  return textSize ? { tag: 'markdown', text_size: textSize, content } : { tag: 'markdown', content };
}

/**
 * 提醒卡片（飞书卡片 2.0）。字段缺失显示 —；无链接时不放「查看商品」按钮。
 * @returns {object} 卡片 JSON（直接作为 msg_type=interactive 的 card 字段）
 */
function buildCard(fields, settings, value) {
  const m = METRICS[settings.metric];
  const title = fields['标题'] || fields['商品ID'] || '未知商品';
  const url = productUrl(fields);
  const fmt = (v) => (v == null ? '—' : String(v));
  const elements = [
    md(
      `**触发条件**　${m.label}达到 ${settings.threshold} 件\n` +
        `**当前${m.label}**　<font color='red'>${value}</font> 件`
    ),
    { tag: 'hr' },
    md(
      `日均增量 ${fmt(metricValue(fields, 'dailyAvg'))} · ` +
        `近 14 天增量 ${fmt(metricValue(fields, 'growth14d'))} · ` +
        `近 30 天增量 ${fmt(metricValue(fields, 'growth30d'))}`,
      'notation'
    ),
  ];
  if (url) {
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '查看商品' },
      type: 'danger_filled',
      width: 'fill',
      behaviors: [{ type: 'open_url', default_url: url }],
    });
  }
  elements.push(md('来自 小红书选品监控台', 'notation'));
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      summary: { content: `${title}：${m.label} ${value} ≥ ${settings.threshold} 件` },
    },
    header: {
      title: { tag: 'plain_text', content: '销量提醒' },
      subtitle: { tag: 'plain_text', content: title },
      template: 'red',
    },
    body: { direction: 'vertical', elements },
  };
}

/** 测试卡片（POST /api/alerts/test 用，不记 fired） */
function buildTestCard(settings) {
  const m = METRICS[settings.metric] || METRICS.growth7d;
  const condText = settings.enabled
    ? `当前设置：${m.label}达到 ${settings.threshold} 件时提醒`
    : `当前设置：提醒未开启（保存的指标为 ${m.label}达到 ${settings.threshold} 件）`;
  return {
    schema: '2.0',
    header: {
      title: { tag: 'plain_text', content: '销量提醒 · 测试' },
      subtitle: { tag: 'plain_text', content: 'Webhook 连通性验证' },
      template: 'red',
    },
    body: {
      direction: 'vertical',
      elements: [
        md('本条消息由「小红书选品监控台」发送，用于验证 Webhook 连通性。'),
        { tag: 'hr' },
        md(condText, 'notation'),
      ],
    },
  };
}

/**
 * 发送飞书自定义机器人卡片消息（msg_type=interactive）；失败 throw（含飞书返回的 msg）。
 * @param {object} card 卡片 JSON（buildCard / buildTestCard 产物）
 * @param {Function} fetchImpl 可注入（测试）
 */
async function sendWebhook(webhookUrl, card, fetchImpl = fetch) {
  let res;
  let json = null;
  try {
    res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msg_type: 'interactive', card }),
    });
    json = await res.json().catch(() => null);
  } catch (err) {
    throw new Error(`Webhook 发送失败：${err.message}`);
  }
  const ok = json && (json.code === 0 || json.StatusCode === 0 || json.code === undefined);
  if (!ok) {
    const detail = json ? json.msg || JSON.stringify(json) : `HTTP ${res.status}`;
    throw new Error(`Webhook 发送失败：${detail}`);
  }
}

/**
 * 评估一轮（products = 商品行 fields 数组）。副作用：修改 alerts.fired。
 * @returns {{sent: Array, failed: Array, evaluated: number}}
 */
async function runAlerts({ products, alerts, fetchImpl, log = () => {} }) {
  const { settings } = alerts;
  const result = { sent: [], failed: [], evaluated: 0 };
  if (!settings.enabled || !settings.webhookUrl) return result;
  for (const fields of products) {
    if (!fields || fields['状态'] !== STATUS_MONITORING) continue;
    const value = isHit(fields, settings);
    if (value == null) {
      if (alerts.fired[fields['商品ID']]) delete alerts.fired[fields['商品ID']]; // 跌破 → 允许回升再触发
      continue;
    }
    result.evaluated++;
    const prev = alerts.fired[fields['商品ID']];
    if (prev) continue; // 本条件已提醒过且未跌破 → 不重复
    try {
      await sendWebhook(settings.webhookUrl, buildCard(fields, settings, value), fetchImpl);
      alerts.fired[fields['商品ID']] = { metric: settings.metric, value, at: new Date().toISOString() };
      result.sent.push({ skuId: fields['商品ID'], title: fields['标题'], value });
      log(`提醒已发送 ${fields['商品ID']} ${METRICS[settings.metric].label}=${value}`);
    } catch (err) {
      result.failed.push({ skuId: fields['商品ID'], title: fields['标题'], error: err.message });
      log(`提醒发送失败 ${fields['商品ID']}: ${err.message}`);
    }
  }
  return result;
}

/**
 * 采集后评估入口（server.doCollect 与 bin/collect 共用）：
 * 读设置 → 未开启直接返回；拉商品行 → 评估发送 → 落盘 fired。
 * @param {object} opts { feishu, alertsFile?, fetchImpl?, log? }
 * @returns {Promise<{sent: Array, failed: Array, evaluated: number}>}
 */
async function evaluateAfterCollect(opts = {}) {
  const alertsFile = opts.alertsFile || DEFAULT_ALERTS_FILE;
  const log = opts.log || (() => {});
  const alerts = loadAlerts(alertsFile);
  if (!alerts.settings.enabled || !alerts.settings.webhookUrl) {
    return { sent: [], failed: [], evaluated: 0 };
  }
  const products = (await opts.feishu.listProducts()).map((r) => r.fields || {});
  const result = await runAlerts({ products, alerts, fetchImpl: opts.fetchImpl, log });
  saveAlerts(alertsFile, alerts); // 发送失败不落 fired → 下轮重试
  return result;
}

module.exports = {
  METRICS,
  DEFAULT_SETTINGS,
  DEFAULT_ALERTS_FILE,
  loadAlerts,
  saveAlerts,
  validateSettings,
  updateSettings,
  metricValue,
  isHit,
  buildCard,
  buildTestCard,
  sendWebhook,
  runAlerts,
  evaluateAfterCollect,
};
