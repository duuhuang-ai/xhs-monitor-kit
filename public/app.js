/* 选品监控台 · 前端逻辑（零依赖，echarts 本地引入） */
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/* ---------- 图标（lucide，16px / 1.5） ---------- */
const ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

/* ---------- 格式化 ---------- */
const fmtInt = (n) => (n == null ? '—' : Number(n).toLocaleString('zh-CN'));
function fmtCn(n) {
  if (n == null) return '—';
  if (n >= 1e8) return (n / 1e8).toFixed(n % 1e8 === 0 ? 0 : 1) + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(n % 1e4 === 0 ? 0 : 1) + '万';
  return Number(n).toLocaleString('zh-CN');
}
function fmtPrice(n) {
  if (n == null) return '—';
  const v = Number(n);
  return '¥' + (Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));
}
const fmtPct = (r) => (r == null ? '—' : (r * 100).toFixed(1) + '%');
const fmtAvg = (n) => (n == null ? '—' : Number(n).toFixed(1).replace(/\.0$/, ''));
function relTime(ms) {
  if (ms == null) return '—';
  const d = new Date(ms);
  const diff = Date.now() - ms;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
  if (diff < 2 * 86400e3) return '昨天 ' + fmtHM(d);
  if (diff < 7 * 86400e3) return Math.floor(diff / 86400e3) + ' 天前';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
const fmtHM = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
function fmtNext(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const tomorrow = new Date(today.getTime() + 86400e3).toDateString() === d.toDateString();
  const label = sameDay ? '今天' : tomorrow ? '明天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${label} ${fmtHM(d)}`;
}

/* ---------- 状态 ---------- */
const state = {
  products: [],
  query: '',
  sort: 'd7',
  cat: 'all',
  page: 1,
  pageSize: 10,
  status: null,
  collecting: false,
  alerts: null,
};

const SORTERS = {
  d7: (a, b) => num(b['近7天增量']) - num(a['近7天增量']),
  d30: (a, b) => num(b['近30天增量']) - num(a['近30天增量']),
  sales: (a, b) => num(b['最新销量']) - num(a['最新销量']),
  avg: (a, b) => num(b['日均销量']) - num(a['日均销量']),
  updated: (a, b) => num(b['最近更新']) - num(a['最近更新']),
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : -Infinity);
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/* ---------- 数据加载 ---------- */
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`);
  return json;
}

async function loadStatus() {
  try {
    state.status = await api('GET', '/api/status');
  } catch { state.status = null; }
  renderStatus();
}

async function loadProducts() {
  const data = await api('GET', '/api/products');
  state.products = data.products || [];
  state.page = 1;
  render();
}

/* ---------- 报头状态：活点是这个产品的签名 ---------- */
function renderStatus() {
  const s = state.status;
  const dot = $('#status-dot');
  const text = $('#status-text');
  if (state.collecting) {
    dot.className = 'dot dot-busy';
    text.textContent = '正在采集销量';
    return;
  }
  if (!s) {
    dot.className = 'dot dot-idle';
    text.textContent = '本地服务未连接';
    return;
  }
  const justNow = s.lastCollectAt && Date.now() - s.lastCollectAt < 60e3;
  const last = s.lastCollectAt ? (justNow ? '刚刚采集' : `上次采集 ${relTime(s.lastCollectAt)}`) : '尚未采集';
  const next = s.nextRunAt ? `下次自动采集 ${fmtNext(s.nextRunAt)}` : '每日自动采集已关闭';
  text.textContent = `${last} · ${next}`;
  dot.className = s.lastCollectAt ? 'dot dot-live' : 'dot dot-idle';
  const link = $('#btn-open-base');
  if (s.config.baseAppUrl) {
    link.hidden = false;
    link.href = s.config.baseAppUrl;
  }
}

/* ---------- 列表 ---------- */
function render() {
  const q = state.query.trim().toLowerCase();
  const rows = state.products
    .filter((p) => state.cat === 'all' || (state.cat === 'lowFan' ? p.lowFanHit : p.risingHit))
    .filter((p) => !q
      || String(p['标题'] || '').toLowerCase().includes(q)
      || String(p['店铺名'] || '').toLowerCase().includes(q)
      || String(p['商品ID'] || '').toLowerCase().includes(q))
    .sort(SORTERS[state.sort] || SORTERS.d7);

  /* 分类条：监控中计数 + 两分类命中数（非监控中不参与） */
  const monitoring = state.products.filter((p) => p['状态'] === '监控中');
  $('#cat-monitoring').textContent = String(monitoring.length);
  $('#cat-total').textContent = monitoring.length === state.products.length ? '' : `共 ${state.products.length} 件`;
  $('#cat-lowfan').textContent = String(state.products.filter((p) => p.lowFanHit).length);
  $('#cat-rising').textContent = String(state.products.filter((p) => p.risingHit).length);

  /* 表体 */
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / state.pageSize));
  if (state.page > pages) state.page = pages;
  const slice = rows.slice((state.page - 1) * state.pageSize, state.page * state.pageSize);
  $('#tbody').innerHTML = state.products.length === 0
    ? ''
    : (slice.length ? slice.map(rowHtml).join('') : emptyHtml());

  $('#empty').hidden = state.products.length !== 0;
  $('#pager').hidden = total === 0 || pages <= 1;
  if (total > 0) {
    $('#pager-info').textContent = `共 ${total} 件 · 第 ${state.page} / ${pages} 页`;
    $('#pg-prev').disabled = state.page <= 1;
    $('#pg-next').disabled = state.page >= pages;
  }
}

/* 分类空态：给出规则提示，而不是干巴巴一句「没有」 */
function emptyHtml() {
  const text = state.cat === 'lowFan'
    ? '暂无「低粉爆款」命中商品<span class="rule">规则：粉丝 1~999 且总销量 ≥ 3×粉丝</span>'
    : state.cat === 'rising'
      ? '暂无「销量飙升」命中商品<span class="rule">规则：近 14 天较前 14 天 +10% 以上且日均 > 5 · 监控满 28 天后参与判断</span>'
      : `没有找到「${esc(state.query.trim())}」相关的商品`;
  return `<tr class="is-blank"><td colspan="9" class="no-match">${text}</td></tr>`;
}

function statusMark(status) {
  if (status === '监控中') return '<i class="dot" title="监控中" aria-label="监控中"></i>';
  if (status === '采集失败') return '<i class="dot dot-warn"></i><span class="st warn">采集失败</span>';
  if (status === '已下架') return '<i class="dot dot-idle"></i><span class="st">已下架</span>';
  return '<i class="dot dot-idle"></i><span class="st">已取消</span>';
}

/* 分类徽章：跟随行内展示，不打断标题 */
function badges(p) {
  let out = '';
  if (p.lowFanHit) out += '<span class="badge">低粉爆款</span>';
  if (p.risingHit) out += '<span class="badge">销量飙升</span>';
  return out;
}

function rowHtml(p) {
  const sku = esc(p['商品ID']);
  const status = p['状态'] || '监控中';
  const link = esc(p['商品链接'] || '#');
  const title = esc(p['标题'] || '（无标题）');
  const shop = esc(p['店铺名'] || '—');
  const noData = !(Array.isArray(p.sparkline30d) && p.sparkline30d.length >= 2);
  return `<tr class="${status === '监控中' ? '' : 'is-off'}" tabindex="0" data-sku="${sku}" aria-label="查看 ${title} 的销量趋势">
    <td class="c-info"><div class="prod">
      ${p['商品图']
        ? `<img class="prod-img" src="${esc(p['商品图'])}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : `<span class="prod-img" aria-hidden="true">${esc(String(p['标题'] || '选').slice(0, 1))}</span>`}
      <div class="prod-text">
        <div class="prod-line">${statusMark(status)}<a class="prod-title" href="${link}" target="_blank" rel="noopener" title="${title}">${title}</a>${badges(p)}</div>
        <div class="prod-line"><span class="prod-price">${fmtPrice(p['价格'])}</span>${p['原价'] != null ? `<s class="prod-origin">${fmtPrice(p['原价'])}</s>` : ''}<span class="prod-time">${p['最近更新'] ? relTime(p['最近更新']) + '更新' : ''}</span></div>
      </div>
    </div></td>
    <td class="c-trend">${sparkline(p.sparkline30d)}</td>
    <td class="num c-sales">${fmtInt(p['最新销量'])}</td>
    <td class="num c-avg">${noData ? '<span class="na">—</span>' : fmtAvg(p['日均销量'])}</td>
    <td class="num c-d7">${noData ? '<span class="na">—</span>' : deltaCell(p['近7天增量'])}</td>
    <td class="num c-d14">${noData ? '<span class="na">—</span>' : deltaCell(p['近14天增量'])}</td>
    <td class="num c-d30">${noData ? '<span class="na">—</span>' : deltaCell(p['近30天增量'])}</td>
    <td class="c-shop"><div class="shop"><span class="shop-name" title="${shop}">${shop}</span><span class="shop-stats">${fmtCn(p['店铺已售'])} · ${fmtCn(p['店铺粉丝'])} · ${p['店铺评分'] != null ? p['店铺评分'] : '—'}</span></div></td>
    <td class="c-ops"><div class="ops">
      <button class="btn btn-ghost btn-sm" data-act="trend">详情</button>
      ${status === '已取消' ? '' : '<button class="btn btn-danger btn-sm" data-act="cancel">取消监控</button>'}
    </div></td>
  </tr>`;
}

/* 增量：涨红、跌绿、没有数据用弱色短横 */
function deltaCell(v, period) {
  const tip = period ? ` title="${esc(period)}"` : '';
  if (typeof v !== 'number') return `<span class="na"${tip}>—</span>`;
  const cls = v > 0 ? 'up' : v < 0 ? 'down' : 'zero';
  const txt = v > 0 ? '+' + fmtInt(v) : fmtInt(v);
  return `<span class="delta ${cls}"${tip}>${txt}</span>`;
}

/* 迷你趋势线：虚线是起点销量，红色上涨，绿色下跌 */
function sparkline(data) {
  const pts = (data || []).filter((d) => d && typeof d.sales === 'number');
  if (pts.length < 2) return '<span class="spark-empty">仅 1 次采样</span>';
  const W = 96, H = 28, PAD = 2;
  const vals = pts.map((d) => d.sales);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const flat = max === min;
  const span = flat ? 1 : max - min;
  const xy = vals.map((v, i) => [
    PAD + (i / (vals.length - 1)) * (W - 2 * PAD),
    flat ? H / 2 : H - PAD - ((v - min) / span) * (H - 2 * PAD),
  ]);
  const f = (n) => n.toFixed(1);
  const line = xy.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');
  const area = `${PAD},${H - PAD} ${line} ${W - PAD},${H - PAD}`;
  const up = vals[vals.length - 1] >= vals[0];
  const color = up ? 'var(--red)' : 'var(--down)';
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <title>销量 ${fmtInt(vals[0])} → ${fmtInt(vals[vals.length - 1])}</title>
    <line x1="0" x2="${W}" y1="${f(xy[0][1])}" y2="${f(xy[0][1])}" style="stroke:rgba(36,31,21,.2)" stroke-dasharray="2 3"/>
    <polygon points="${area}" style="fill:${color}" opacity="0.1"/>
    <polyline points="${line}" fill="none" style="stroke:${color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

/* ---------- 分类条 ---------- */
document.querySelectorAll('.cat').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.cat = btn.dataset.cat;
    state.page = 1;
    document.querySelectorAll('.cat').forEach((b) => b.classList.toggle('on', b === btn));
    render();
  });
});
$('#btn-rules').addEventListener('click', (e) => {
  e.preventDefault();
  openModal($('#rules-modal'));
});

/* ---------- 工具条 ---------- */
$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  state.page = 1;
  render();
});
$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  render();
});
$('#pg-prev').addEventListener('click', () => { state.page--; render(); });
$('#pg-next').addEventListener('click', () => { state.page++; render(); });

/* 整行可点开趋势；标题链接去小红书，按钮各管各的 */
$('#tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-sku]');
  if (!tr || e.target.closest('a')) return;
  const act = e.target.closest('[data-act]');
  if (act && act.dataset.act === 'cancel') { cancelProduct(tr.dataset.sku); return; }
  openTrend(tr.dataset.sku);
});
$('#tbody').addEventListener('keydown', (e) => {
  if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget.activeElement) return;
  const tr = e.target.closest('tr[data-sku]');
  if (!tr) return;
  e.preventDefault();
  openTrend(tr.dataset.sku);
});

$('#empty').addEventListener('click', (e) => {
  if (e.target.closest('[data-add]')) openAdd();
});

/* ---------- 立即采集 ---------- */
$('#btn-collect').addEventListener('click', async () => {
  if (state.collecting) return;
  state.collecting = true;
  const btn = $('#btn-collect');
  btn.disabled = true;
  btn.classList.add('is-busy');
  $('span', btn).textContent = '采集中';
  renderStatus();
  try {
    const r = await api('POST', '/api/collect');
    const ok = r.okCount || 0;
    const failed = r.failedCount || 0;
    const sent = r.alertsSent || 0;
    let msg;
    let isErr = false;
    if (failed > 0) { msg = `采集完成：${ok} 件成功，${failed} 件失败`; isErr = true; }
    else if (ok === 0) msg = '没有监控中的商品';
    else msg = `已更新 ${ok} 件商品的销量`;
    if (sent > 0) msg += `，已发送 ${sent} 条销量提醒`;
    if ((r.alertsFailed || 0) > 0) { msg += `，${r.alertsFailed} 条提醒未送达（下轮采集自动重试）`; isErr = true; }
    toast(msg, isErr);
    await Promise.all([loadProducts(), loadStatus()]);
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.collecting = false;
    btn.disabled = false;
    btn.classList.remove('is-busy');
    $('span', btn).textContent = '立即采集';
    renderStatus();
  }
});

/* ---------- 弹窗通用：开关、焦点、Esc、Tab ---------- */
const openModals = () => [...document.querySelectorAll('.modal:not([hidden])')];

function syncScrollLock() {
  document.body.style.overflow = openModals().length ? 'hidden' : '';
}
function openModal(el, focusSel) {
  el._opener = document.activeElement;
  el.hidden = false;
  syncScrollLock();
  const target = focusSel ? $(focusSel, el) : $('[data-close]', el);
  if (target) target.focus();
}
function closeModal(el) {
  if (!el || el.hidden) return;
  el.hidden = true;
  if (el.id === 'trend-modal') resetTrend();
  syncScrollLock();
  const opener = el._opener;
  el._opener = null;
  if (opener && document.contains(opener) && typeof opener.focus === 'function') opener.focus();
}

document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeModal(m);
  });
});
document.addEventListener('keydown', (e) => {
  const top = openModals().pop();
  if (!top) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (top.id === 'confirm-modal') settleConfirm(false);
    else closeModal(top);
    return;
  }
  if (e.key !== 'Tab') return;
  const items = [...top.querySelectorAll('a[href], button:not([disabled]), textarea, input, select')]
    .filter((n) => n.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !top.contains(active))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (active === last || !top.contains(active))) { e.preventDefault(); first.focus(); }
});

/* ---------- 添加商品 ---------- */
function openAdd() {
  $('#add-results').hidden = true;
  $('#add-results').innerHTML = '';
  openModal($('#add-modal'), '#add-input');
}
$('#btn-add').addEventListener('click', openAdd);

$('#add-submit').addEventListener('click', async () => {
  const input = $('#add-input').value.trim();
  if (!input) { toast('请先粘贴商品链接', true); $('#add-input').focus(); return; }
  const btn = $('#add-submit');
  btn.disabled = true;
  btn.textContent = '添加中…';
  try {
    const r = await api('POST', '/api/products', { input });
    const results = r.results || [];
    const box = $('#add-results');
    box.hidden = false;
    box.innerHTML = results.map((row, i) => {
      const ok = row.ok;
      const monitored = state.products.some((p) => p['商品ID'] === row.skuId && p['状态'] === '监控中');
      const note = !ok ? esc(row.reason || '添加失败')
        : monitored ? '已在监控中'
          : `已添加 · ${esc(String(row.skuId || '').slice(0, 10))}…`;
      return `<div class="result-row ${ok ? 'ok' : 'bad'}" style="animation-delay:${Math.min(i, 6) * 40}ms" title="${esc(row.input)}">
        ${icon(ok ? 'check' : 'alert')}
        <span class="rt">${esc(String(row.input).slice(0, 80))}</span>
        <span class="rs">${note}</span>
      </div>`;
    }).join('');
    if (results.some((x) => x.ok)) {
      $('#add-input').value = '';
      await loadProducts();
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '添加';
  }
});

/* ---------- 取消监控：两步确认 ---------- */
let confirmResolve = null;
function askConfirm({ title, body, okText, cancelText }) {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $('#cf-title').textContent = title;
    $('#cf-body').textContent = body;
    $('#cf-ok').textContent = okText;
    $('#cf-cancel').textContent = cancelText;
    openModal($('#confirm-modal'), '#cf-cancel');
  });
}
function settleConfirm(answer) {
  if ($('#confirm-modal').hidden) return;
  const resolve = confirmResolve;
  confirmResolve = null;
  closeModal($('#confirm-modal'));
  if (resolve) resolve(answer);
}
$('#cf-ok').addEventListener('click', () => settleConfirm(true));
$('#cf-cancel').addEventListener('click', () => settleConfirm(false));

async function cancelProduct(sku) {
  const ok = await askConfirm({
    title: '取消监控这件商品？',
    body: '取消后不再每日采集它的销量。历史数据会保留，重新添加商品链接即可恢复。',
    okText: '取消监控',
    cancelText: '继续监控',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/products/${sku}`);
    toast('已取消监控');
    if (trend.sku === sku) closeModal($('#trend-modal'));
    await loadProducts();
  } catch (err) {
    toast(err.message, true);
  }
}

/* ---------- 销量趋势弹窗 ---------- */
const trend = { sku: null, data: null, metric: 'sales', range: 30, chart: null };
const METRICS = {
  sales: { key: 'sales', name: '商品销量' },
  fans: { key: 'fans', name: '店铺粉丝' },
  score: { key: 'score', name: '店铺评分' },
};
const resizeChart = () => { if (trend.chart) trend.chart.resize(); };

async function openTrend(sku) {
  const p = state.products.find((x) => x['商品ID'] === sku) || {};
  trend.sku = sku;
  trend.metric = 'sales';
  trend.range = 30;
  fillTrendHead(p, null);
  $('#t-kpis').innerHTML = '';
  $('#t-history').innerHTML = '';
  openModal($('#trend-modal'));
  try {
    trend.data = await api('GET', `/api/products/${sku}/history?days=365`);
    if (trend.sku !== sku) return; /* 弹窗已被关闭 */
    fillTrendHead(p, trend.data);
    renderTrendKpis(p);
    renderTrendHistory();
    syncSeg('#t-metric', 'sales');
    syncSeg('#t-range', '30');
    renderChart();
  } catch (err) {
    toast(err.message, true);
    closeModal($('#trend-modal'));
  }
}

function fillTrendHead(p, data) {
  const status = p['状态'] || '监控中';
  const snaps = data ? (data.snapshots || []).length : 0;
  const days = data ? ((data.kpis || {}).monitoredDays || 0) : 0;
  $('#t-img').src = p['商品图'] || '';
  const a = $('#t-title');
  a.textContent = p['标题'] || p['商品ID'] || '';
  a.href = p['商品链接'] || '#';
  a.title = p['标题'] || '';
  $('#t-meta').textContent = data
    ? `${p['店铺名'] || '—'} · 监控 ${days} 天 · 采集 ${snaps} 次`
    : (p['店铺名'] || '—');
  $('#t-price').textContent = fmtPrice(p['价格']);
  $('#t-origin').textContent = p['原价'] != null ? fmtPrice(p['原价']) : '';
  const st = $('#t-status');
  const abnormal = status !== '监控中';
  st.hidden = !abnormal;
  st.textContent = status;
  st.className = 'status ' + (status === '采集失败' ? 'warn' : 'off');
  $('#t-link').href = p['商品链接'] || '#';
  $('#t-cancel').hidden = status === '已取消';
}

function renderTrendKpis(p) {
  const k = (trend.data && trend.data.kpis) || {};
  const items = [
    ['日均销量', fmtAvg(k.dailyAvg), null],
    ['近 7 天增量', deltaText(k.delta7d), k.delta7d],
    ['近 14 天增量', deltaText(k.delta14d), k.delta14d],
    ['近 30 天增量', deltaText(k.delta30d), k.delta30d],
    ['累计增幅', fmtPct(k.totalGrowthPct), k.totalGrowthPct],
  ];
  $('#t-kpis').innerHTML = items.map(([label, val, dir]) => {
    const cls = typeof dir === 'number' ? (dir > 0 ? 'up' : dir < 0 ? 'down' : '') : '';
    return `<div class="kpi"><dt>${label}</dt><dd class="${cls}">${val}</dd></div>`;
  }).join('');
}
const deltaText = (n) => (n == null ? '—' : n > 0 ? '+' + fmtInt(n) : n < 0 ? fmtInt(n) : '0');

function renderTrendHistory() {
  const rows = ((trend.data && trend.data.snapshots) || []).slice().reverse();
  $('#t-history').innerHTML = rows.length
    ? rows.map((s) => `<tr>
        <td>${esc(s.date)}</td>
        <td class="num">${fmtPrice(s.price)}</td>
        <td class="num">${fmtInt(s.sales)}</td>
        <td class="num">${deltaCell(s.salesChange)}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="history-empty">还没有采集记录</td></tr>';
}

function syncSeg(sel, val) {
  document.querySelectorAll(`${sel} .seg-btn`).forEach((b) => {
    b.classList.toggle('on', b.dataset.v === String(val));
  });
}

/* 主图：全页颜色最足的地方。一根朱砂线，其余都是弱色 */
function renderChart() {
  const box = $('#t-chart');
  if (!window.echarts) { box.innerHTML = '<p class="chart-empty">图表库未加载</p>'; return; }
  if (!trend.chart) {
    trend.chart = echarts.init(box);
    window.addEventListener('resize', resizeChart);
  }
  const def = METRICS[trend.metric];
  const sliced = ((trend.data && trend.data.snapshots) || []).slice(-trend.range);
  const dates = sliced.map((s) => s.date);
  const values = sliced.map((s) => (s[def.key] == null ? null : s[def.key]));
  const isScore = trend.metric === 'score';
  if (values.filter((v) => v != null).length < 2) {
    trend.chart.setOption({
      title: { text: '采集两次后显示趋势', left: 'center', top: 'middle', textStyle: { color: '#7B7264', fontSize: 13, fontWeight: 400 } },
    }, true);
    return;
  }
  const RED = '#D4202F';
  const fmtValue = (v) => {
    if (v == null) return '—';
    if (isScore) return Number(v).toFixed(2);
    return Number.isInteger(v) ? v.toLocaleString('zh-CN') : String(v);
  };
  trend.chart.setOption({
    animationDuration: 400,
    animationDurationUpdate: 300,
    animationEasing: 'cubicOut',
    textStyle: { fontFamily: getComputedStyle(document.body).fontFamily },
    grid: { left: 8, right: 24, top: 24, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#241F15',
      borderWidth: 0,
      padding: [8, 12],
      textStyle: { color: '#FBF7EE', fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: 'rgba(36,31,21,.25)' } },
      formatter: (params) => {
        const p = params[0];
        return `${esc(dates[p.dataIndex])}<br>${def.name}　<b>${fmtValue(p.value)}</b>`;
      },
    },
    xAxis: {
      type: 'category',
      data: dates.map((d) => d.slice(5).replace('-', '/')),
      boundaryGap: false,
      axisLine: { lineStyle: { color: 'rgba(36,31,21,.2)' } },
      axisTick: { show: false },
      axisLabel: { color: '#7B7264', fontSize: 12, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      scale: true,
      splitNumber: 4,
      splitLine: { lineStyle: { color: 'rgba(36,31,21,.08)' } },
      axisLabel: {
        color: '#7B7264',
        fontSize: 12,
        formatter: (v) => (isScore ? Number(v).toFixed(2) : v >= 1e4 ? `${+(v / 1e4).toFixed(1)}万` : String(Math.round(v))),
      },
    },
    series: [{
      name: def.name,
      type: 'line',
      data: values,
      connectNulls: true,
      smooth: 0.25,
      showSymbol: sliced.length <= 14,
      symbol: 'circle',
      symbolSize: 7,
      itemStyle: { color: RED, borderColor: '#FDFBF6', borderWidth: 2 },
      lineStyle: { color: RED, width: 2 },
      areaStyle: {
        color: {
          type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [{ offset: 0, color: 'rgba(212,32,47,.16)' }, { offset: 1, color: 'rgba(212,32,47,0)' }],
        },
      },
    }],
  }, true);
}

$('#t-metric').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  trend.metric = b.dataset.v;
  syncSeg('#t-metric', trend.metric);
  renderChart();
});
$('#t-range').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  trend.range = Number(b.dataset.v);
  syncSeg('#t-range', trend.range);
  renderChart();
});
$('#t-cancel').addEventListener('click', () => { if (trend.sku) cancelProduct(trend.sku); });

function resetTrend() {
  if (trend.chart) { trend.chart.dispose(); trend.chart = null; }
  trend.sku = null;
  trend.data = null;
}

/* ---------- toast ---------- */
let toastTimer = null;
function toast(msg, isErr) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isErr ? ' err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- 销量提醒 ---------- */
const METRIC_LABEL = {
  yesterdaySales: '昨日销量',
  dailyAvg: '日均增量',
  growth7d: '近 7 天增量',
  growth14d: '近 14 天增量',
  growth30d: '近 30 天增量',
};
/* 消息预览的示例数值（对齐官方教程示例） */
const METRIC_EXAMPLE = {
  yesterdaySales: 61,
  dailyAvg: 55,
  growth7d: 386,
  growth14d: 720,
  growth30d: 1580,
};

function syncBell() {
  $('#btn-alert').classList.toggle('is-on', !!(state.alerts && state.alerts.enabled));
}

function syncAlertForm() {
  const s = state.alerts || {};
  const on = !!(s.enabled);
  $('#alert-on').classList.toggle('on', on);
  $('#alert-on').setAttribute('aria-checked', on ? 'true' : 'false');
  $('#f-webhook').classList.toggle('is-dim', !on);
  $('#f-cond').classList.toggle('is-dim', !on);
  $('#alert-webhook').value = s.webhookUrl || '';
  $('#alert-metric').value = s.metric || 'growth7d';
  $('#alert-threshold').value = s.threshold != null ? s.threshold : 300;
}

/* 消息预览随指标 + 阈值联动 */
function syncMsg() {
  const metric = $('#alert-metric').value;
  const threshold = numOf($('#alert-threshold').value) || 0;
  const label = METRIC_LABEL[metric] || '近 7 天增量';
  $('#msg-cond').textContent = `${label}达到 ${threshold || '—'}`;
  const valEl = $('#msg-val');
  valEl.textContent = String(METRIC_EXAMPLE[metric] || 0);
  valEl.parentElement.firstChild.textContent = `当前${label}：`;
}

$('#btn-alert').addEventListener('click', async () => {
  openModal($('#alert-modal'), '#alert-on');
  try {
    const r = await api('GET', '/api/alerts/settings');
    state.alerts = r.settings || null;
    syncAlertForm();
    syncMsg();
    syncBell();
  } catch (err) {
    toast('提醒设置加载失败：' + err.message, true);
  }
});

$('#alert-on').addEventListener('click', () => {
  const on = !$('#alert-on').classList.contains('on');
  $('#alert-on').classList.toggle('on', on);
  $('#alert-on').setAttribute('aria-checked', on ? 'true' : 'false');
  $('#f-webhook').classList.toggle('is-dim', !on);
  $('#f-cond').classList.toggle('is-dim', !on);
});

$('#alert-metric').addEventListener('change', syncMsg);
$('#alert-threshold').addEventListener('input', syncMsg);

$('#alert-save').addEventListener('click', async () => {
  const enabled = $('#alert-on').classList.contains('on');
  const body = {
    enabled,
    webhookUrl: $('#alert-webhook').value.trim(),
    metric: $('#alert-metric').value,
    threshold: numOf($('#alert-threshold').value),
  };
  const btn = $('#alert-save');
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    const r = await api('PUT', '/api/alerts/settings', body);
    state.alerts = r.settings;
    syncBell();
    toast('提醒设置已保存' + (r.settings.enabled ? '' : '（已关闭）'));
    closeModal($('#alert-modal'));
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '保存';
  }
});

$('#alert-test').addEventListener('click', async () => {
  const url = $('#alert-webhook').value.trim();
  if (!url) { toast('请先填写 Webhook 地址', true); $('#alert-webhook').focus(); return; }
  const btn = $('#alert-test');
  btn.disabled = true;
  btn.textContent = '发送中…';
  try {
    await api('POST', '/api/alerts/test', { webhookUrl: url });
    toast('测试消息已发送，请到飞书群查收');
  } catch (err) {
    toast('发送失败：' + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '发送测试';
  }
});

/* ---------- 启动 ---------- */
(async function init() {
  try {
    await Promise.all([loadStatus(), loadProducts(), loadAlertsSettings()]);
  } catch (err) {
    toast('加载失败：' + err.message, true);
  }
  setInterval(loadStatus, 60e3);
})();

async function loadAlertsSettings() {
  try {
    const r = await api('GET', '/api/alerts/settings');
    state.alerts = r.settings || null;
    syncBell();
  } catch { /* 铃铛状态静默降级 */ }
}
