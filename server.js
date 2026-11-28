'use strict';

/**
 * 本地 Web 服务（Task 6）。
 * - 静态服务 public/（前端页面）
 * - REST API：/api/products（列表/添加）、/api/products/{sku}/history、/api/collect、/api/status、DELETE 取消
 * - 飞书请求全部经本服务发出（绕过浏览器 CORS，授权码不出本机）
 * - 调度器：每 tickMs 检查 shouldCollectNow → runCollection；state.json 记录 lastCollectAt（重启补采依据）
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { FeishuClient } = require('./lib/feishu.js');
const { runCollection, addProduct } = require('./lib/collector.js');
const { fetchProduct } = require('./lib/xhs.js');
const { getProductsView, getHistory } = require('./lib/store.js');
const {
  loadAlerts,
  updateSettings,
  buildTestMessage,
  sendWebhook,
  evaluateAfterCollect,
  DEFAULT_ALERTS_FILE,
} = require('./lib/alerts.js');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DEFAULT_STATE_FILE = path.resolve(__dirname, 'state.json');
const CATCHUP_MS = 26 * 3600_000; // 超过 26h 未采 → 立即补采（覆盖整个采集窗口的重启场景）

function loadEnvIfPresent() {
  const envPath = path.resolve(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function sameLocalDay(aMs, bMs) {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * 调度判定（纯函数，独立测试）：
 * - dailyHour == null → 调度禁用，恒 false
 * - 当日已采 → false（幂等）
 * - 距上次 > 26h → true（重启补采）
 * - 否则：本地小时 ≥ dailyHour 且今日未采 → true
 */
function shouldCollectNow(nowMs, { lastCollectAt, dailyHour }) {
  if (dailyHour == null) return false;
  if (lastCollectAt != null) {
    if (sameLocalDay(lastCollectAt, nowMs)) return false;
    if (nowMs - lastCollectAt > CATCHUP_MS) return true;
  }
  return new Date(nowMs).getHours() >= dailyHour;
}

/** 下次计划采集时间（供 /api/status 展示；调度禁用 → null） */
function nextRunAt(nowMs, { lastCollectAt, dailyHour }) {
  if (dailyHour == null) return null;
  const now = new Date(nowMs);
  if (lastCollectAt == null || !sameLocalDay(lastCollectAt, nowMs) || now.getHours() < dailyHour) {
    const next = new Date(now);
    if (now.getHours() >= dailyHour && (lastCollectAt == null || !sameLocalDay(lastCollectAt, nowMs))) {
      // 今日未采且已过小时 → 立即（下一个 tick）
      return new Date(nowMs + 60_000).toISOString();
    }
    next.setHours(dailyHour, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }
  // 今日已采 → 明日 dailyHour
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(dailyHour, 0, 0, 0);
  return next.toISOString();
}

function maskToken(token) {
  const s = String(token || '');
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 403, { error: '非法路径' });
    return;
  }
  const rel = decoded === '/' ? '/index.html' : decoded;
  const filePath = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(res, 403, { error: '禁止访问' });
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

/**
 * 启动服务。
 * @param {object} opts { feishu?, fetchProductImpl?, port?, dailyHour?, tickMs?, stateFile? }
 *   注入式依赖供测试；缺省走 .env + 真实实现。
 * @returns {Promise<{http, port}>}
 */
/** DAILY_HOUR 解析：未设置/留空/非法 → 默认 9；off/负数 → null（关闭调度）；其余 clamp 0-23 */
function parseDailyHour(raw) {
  if (raw === undefined || raw === null) return 9;
  const s = String(raw).trim();
  if (s === '') return 9;
  if (/^off$/i.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return 9;
  if (n < 0) return null;
  return Math.min(23, Math.max(0, Math.round(n)));
}

async function startServer(opts = {}) {
  const feishu = opts.feishu || new FeishuClient();
  if (typeof feishu.assertConfigured === 'function') feishu.assertConfigured();
  const fetchProductImpl = opts.fetchProductImpl || fetchProduct;
  const port = opts.port ?? (Number(process.env.PORT) || 5666);
  const dailyHour = 'dailyHour' in opts ? opts.dailyHour : parseDailyHour(process.env.DAILY_HOUR);
  const tickMs = opts.tickMs ?? 60_000;
  const stateFile = 'stateFile' in opts ? opts.stateFile : DEFAULT_STATE_FILE;
  const alertsFile = 'alertsFile' in opts ? opts.alertsFile : DEFAULT_ALERTS_FILE;

  const state = { lastCollectAt: null };
  try {
    if (stateFile && fs.existsSync(stateFile)) {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (saved && typeof saved.lastCollectAt === 'number') state.lastCollectAt = saved.lastCollectAt;
    }
  } catch {
    /* 状态文件损坏 → 当作未采过 */
  }
  const persistState = () => {
    if (!stateFile) return;
    try {
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    } catch {
      /* 落盘失败不致命 */
    }
  };

  let collecting = false;
  async function doCollect() {
    if (collecting) return null; // 并发保护
    collecting = true;
    try {
      const summary = await runCollection({ feishu, fetchProductImpl });
      state.lastCollectAt = Date.now();
      persistState();
      // 采集后评估销量提醒（提醒故障不影响采集结果）
      let alertsSent = 0;
      let alertsFailed = 0;
      try {
        const r = await evaluateAfterCollect({
          feishu,
          alertsFile,
          log: (m) => console.log(`[alerts] ${m}`),
        });
        alertsSent = r.sent.length;
        alertsFailed = r.failed.length;
      } catch (err) {
        console.error(`[alerts] 评估失败：${err.message}`);
      }
      return {
        ok: summary.failedCount === 0,
        okCount: summary.okCount,
        failedCount: summary.failedCount,
        errors: summary.errors,
        lastCollectAt: state.lastCollectAt,
        alertsSent,
        alertsFailed,
      };
    } finally {
      collecting = false;
    }
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname;
    try {
      // ---- REST API ----
      if (p === '/api/products' && req.method === 'GET') {
        const products = await getProductsView(feishu);
        return sendJson(res, 200, { products, lastCollectAt: state.lastCollectAt });
      }

      if (p === '/api/products' && req.method === 'POST') {
        let body;
        try {
          body = JSON.parse(await readBody(req) || '{}');
        } catch {
          return sendJson(res, 400, { error: '请求体不是合法 JSON' });
        }
        if (typeof body.input !== 'string' || !body.input.trim()) {
          return sendJson(res, 400, { error: 'input 必填：请粘贴商品链接（多行文本）' });
        }
        const { results } = await addProduct(feishu, body.input, { fetchProductImpl });
        return sendJson(res, 200, { results });
      }

      const historyMatch = /^\/api\/products\/([0-9a-zA-Z]+)\/history$/.exec(p);
      if (historyMatch && req.method === 'GET') {
        const skuId = historyMatch[1];
        const days = Math.min(Math.max(Number(u.searchParams.get('days')) || 90, 1), 365);
        const { snapshots, kpis } = await getHistory(feishu, skuId, days);
        return sendJson(res, 200, { snapshots, kpis });
      }

      const delMatch = /^\/api\/products\/([0-9a-zA-Z]+)$/.exec(p);
      if (delMatch && req.method === 'DELETE') {
        const skuId = delMatch[1];
        const recordId = await feishu.updateProductStatus(skuId, '已取消');
        if (recordId == null) return sendJson(res, 404, { error: '商品不存在' });
        return sendJson(res, 200, { ok: true });
      }

      if (p === '/api/collect' && req.method === 'POST') {
        const result = await doCollect();
        if (result == null) return sendJson(res, 409, { error: '正在采集中，请稍候' });
        return sendJson(res, 200, result);
      }

      if (p === '/api/alerts/settings' && req.method === 'GET') {
        return sendJson(res, 200, { settings: loadAlerts(alertsFile).settings });
      }

      if (p === '/api/alerts/settings' && req.method === 'PUT') {
        let body;
        try {
          body = JSON.parse(await readBody(req) || '{}');
        } catch {
          return sendJson(res, 400, { error: '请求体不是合法 JSON' });
        }
        const v = updateSettings(alertsFile, body);
        if (!v.ok) return sendJson(res, 400, { error: v.error });
        return sendJson(res, 200, { ok: true, settings: v.settings });
      }

      if (p === '/api/alerts/test' && req.method === 'POST') {
        let body = {};
        try {
          body = JSON.parse(await readBody(req) || '{}');
        } catch {
          return sendJson(res, 400, { error: '请求体不是合法 JSON' });
        }
        const settings = loadAlerts(alertsFile).settings;
        const url = String(body.webhookUrl || settings.webhookUrl || '').trim();
        if (!url) {
          return sendJson(res, 400, { error: '请先填写 Webhook 地址（或保存设置）' });
        }
        try {
          await sendWebhook(url, buildTestMessage(settings), opts.alertsFetchImpl || fetch);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err.message });
        }
      }

      if (p === '/api/status' && req.method === 'GET') {
        return sendJson(res, 200, {
          lastCollectAt: state.lastCollectAt,
          nextRunAt: nextRunAt(Date.now(), { lastCollectAt: state.lastCollectAt, dailyHour }),
          config: {
            dailyHour,
            port,
            baseAppToken: maskToken(feishu.baseAppToken),
            // 完整 Base 链接非机密（访问仍需登录+权限），供前端「打开多维表格」
            baseAppUrl: `https://feishu.cn/base/${feishu.baseAppToken}`,
          },
        });
      }

      if (p.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'unknown api' });
      }

      // ---- 静态文件 ----
      if (req.method === 'GET' || req.method === 'HEAD') {
        return serveStatic(res, p);
      }
      sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      console.error(`[server] ${req.method} ${p} →`, err.message);
      sendJson(res, 500, { error: `服务器内部错误：${err.message}` });
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;

  // ---- 调度器 ----
  if (dailyHour != null || state.lastCollectAt != null) {
    const timer = setInterval(async () => {
      if (collecting) return;
      if (shouldCollectNow(Date.now(), { lastCollectAt: state.lastCollectAt, dailyHour })) {
        console.log(`[scheduler] 触发每日采集（dailyHour=${dailyHour}）`);
        const r = await doCollect();
        if (r) console.log(`[scheduler] 采集完成：成功 ${r.okCount}，失败 ${r.failedCount}`);
      }
    }, tickMs);
    timer.unref?.();
  }

  return {
    http: server,
    port: actualPort,
    state,
    _doCollect: doCollect, // 测试/调试钩子
  };
}

if (require.main === module) {
  loadEnvIfPresent();
  startServer()
    .then(({ port }) => {
      console.log(`小红书选品监控已启动：http://127.0.0.1:${port}`);
      console.log('Ctrl+C 停止；每日采集时间见 .env DAILY_HOUR');
    })
    .catch((err) => {
      console.error(`启动失败：${err.message}`);
      console.error('请先运行 npm run setup 完成 .env 配置');
      process.exit(1);
    });
}

module.exports = { startServer, shouldCollectNow, nextRunAt, maskToken, sameLocalDay, parseDailyHour };
