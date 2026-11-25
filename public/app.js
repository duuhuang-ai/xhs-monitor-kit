/* 选品监控台 · 前端逻辑（零依赖，echarts 本地引入） */
'use strict';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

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
const fmtPct = (r) => (r == null || Number(r) === 0 ? '—' : (r * 100).toFixed(1) + '%');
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
  if (!iso) return '已停用';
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
  sort: 'recent',
  page: 1,
  pageSize: 10,
  status: null,
  collecting: false,
};

const SORTERS = {
  recent: (a, b) => num(b['最近新增']) - num(a['最近新增']),
  d7: (a, b) => num(b['近7天增量']) - num(a['近7天增量']),
  d30: (a, b) => num(b['近30天增量']) - num(a['近30天增量']),
  sales: (a, b) => num(b['最新销量']) - num(a['最新销量']),
  avg: (a, b) => num(b['日均销量']) - num(a['日均销量']),
  updated: (a, b) => num(b['最近更新']) - num(a['最近更新']),
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : -Infinity);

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

function renderStatus() {
  const s = state.status;
  const dot = $('#status-dot');
  const text = $('#status-text');
  if (!s) { text.textContent = '本地服务运行中'; return; }
  const next = s.nextRunAt ? `，下次 ${fmtNext(s.nextRunAt)}` : '';
  text.textContent = `每日 ${String(s.config.dailyHour).padStart(2, '0')}:00 采集${next}`;
  dot.className = 'dot dot-live';
  $('#stat-last').textContent = s.lastCollectAt ? relTime(s.lastCollectAt) : '从未采集';
  $('#stat-next').textContent = fmtNext(s.nextRunAt);
  const baseBtn = $('#btn-open-base');
  if (s.config.baseAppUrl) { baseBtn.hidden = false; baseBtn.onclick = () => window.open(s.config.baseAppUrl, '_blank'); }
}

/* ---------- 渲染 ---------- */
function render() {
  const q = state.query.trim().toLowerCase();
  const rows = state.products
    .filter((p) => !q
      || String(p['标题'] || '').toLowerCase().includes(q)
      || String(p['店铺名'] || '').toLowerCase().includes(q)
      || String(p['商品ID'] || '').toLowerCase().includes(q))
    .sort(SORTERS[state.sort] || SORTERS.recent);

  /* 统计条 */
  const monitoring = state.products.filter((p) => p['状态'] === '监控中');
  const totalRecent = monitoring.reduce((s, p) => s + num(p['最近新增'] > -Infinity ? p['最近新增'] : 0), 0);
  const totalRev = monitoring.reduce((s, p) => {
    const d30 = num(p['近30天增量'] > -Infinity ? p['近30天增量'] : 0);
    const price = typeof p['价格'] === 'number' ? p['价格'] : 0;
    return s + d30 * price;
  }, 0);
  setStat('#stat-count', fmtInt(state.products.length), false);
  setStat('#stat-monitoring', fmtInt(monitoring.length), false);
  setStat('#stat-delta', '+' + fmtCn(totalRecent), true);
  setStat('#stat-revenue', '¥' + fmtCn(Math.round(totalRev)), true);

  /* 表体 */
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / state.pageSize));
  if (state.page > pages) state.page = pages;
  const slice = rows.slice((state.page - 1) * state.pageSize, state.page * state.pageSize);
  $('#tbody').innerHTML = slice.length
    ? slice.map(rowHtml).join('')
    : `<tr><td colspan="14" class="muted" style="text-align:center;padding:28px 0">无匹配商品${q ? `（搜索「${esc(state.query.trim())}」）` : ''}</td></tr>`;

  $('#empty').hidden = state.products.length !== 0;

  const pager = $('#pager');
  if (total === 0) { pager.hidden = true; }
  else {
    pager.hidden = false;
    $('#pager-info').textContent = `共 ${total} 件 · 第 ${state.page}/${pages} 页`;
    $('#pg-prev').disabled = state.page <= 1;
    $('#pg-next').disabled = state.page >= pages;
  }
}

function setStat(sel, text, up) {
  const el = $(sel);
  el.textContent = text;
  el.classList.toggle('up', !!up);
}

const BADGES = {
  '监控中': 'badge badge-monitoring',
  '采集失败': 'badge badge-failed',
  '已下架': 'badge badge-delisted',
  '已取消': 'badge badge-cancelled',
};

function rowHtml(p) {
  const sku = esc(p['商品ID']);
  const status = p['状态'] || '监控中';
  const off = status === '已下架' || status === '已取消';
  return `<tr class="${off ? 'is-off' : ''}" data-sku="${sku}">
    <td class="col-info"><div class="prod">
      ${p['商品图'] ? `<img src="${esc(p['商品图'])}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <div class="prod-text">
        <div class="prod-line1">
          <a class="prod-title" href="${esc(p['商品链接'] || '#')}" target="_blank" rel="noopener" title="${esc(p['标题'])}">${esc(p['标题'] || '（无标题）')}</a>
          <span class="${BADGES[status] || 'badge badge-cancelled'}">${esc(status)}</span>
        </div>
        <div><span class="prod-shop">${esc(p['店铺名'] || '—')}</span></div>
        <div><span class="prod-price">${fmtPrice(p['价格'])}</span>${p['原价'] != null ? `<span class="prod-origin">${fmtPrice(p['原价'])}</span>` : ''}</div>
      </div>
    </div></td>
    <td class="col-trend">${sparkline(p.sparkline30d)}</td>
    <td class="num num-int">${fmtInt(p['最新销量'])}</td>
    <td class="num">${deltaCell(p['最近新增'], p['最近新增区间'])}</td>
    <td class="num">${fmtPct(p['新增销量占比'])}</td>
    <td class="num num-int">${p['日均销量'] != null ? p['日均销量'] : '—'}</td>
    <td class="num">${deltaCell(p['近7天增量'])}</td>
    <td class="num">${deltaCell(p['近14天增量'])}</td>
    <td class="num">${deltaCell(p['近30天增量'])}</td>
    <td class="num">${fmtCn(p['店铺已售'])}</td>
    <td class="num">${fmtCn(p['店铺粉丝'])}</td>
    <td class="num">${p['店铺评分'] != null ? p['店铺评分'] : '—'}</td>
    <td class="num">${relTime(p['最近更新'])}</td>
    <td class="col-ops"><div class="ops">
      <button class="btn-mini" data-act="trend">趋势</button>
      ${status === '已取消' ? '' : `<button class="btn-mini danger" data-act="cancel">取消</button>`}
    </div></td>
  </tr>`;
}

function deltaCell(v, period) {
  const n = typeof v === 'number' ? v : null;
  let cls = 'delta-zero';
  let txt = '—';
  if (n != null && n > 0) { cls = 'delta delta-up'; txt = '+' + fmtInt(n); }
  else if (n != null && n < 0) { cls = 'delta delta-down'; txt = fmtInt(n); }
  else if (n != null) { cls = 'delta delta-zero'; txt = '0'; }
  const tip = period ? ` title="${esc(period)}"` : '';
  return `<span class="${cls}"${tip}>${txt}</span>`;
}

/* 迷你趋势图（内联 SVG，渐变 id 逐行唯一） */
let sgSeq = 0;
function sparkline(data) {
  if (!data || data.length < 2) {
    return `<span class="muted">采样中…</span>`;
  }
  const W = 110, H = 30, PAD = 2;
  const gid = `sg-${++sgSeq}`;
  const vals = data.map((d) => d.sales);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pts = data.map((d, i) => {
    const x = PAD + (i / (data.length - 1)) * (W - 2 * PAD);
    const y = H - PAD - ((d.sales - min) / span) * (H - 2 * PAD);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const line = pts.map((p) => p.join(',')).join(' ');
  const area = `${PAD},${H - PAD} ${line} ${W - PAD},${H - PAD}`;
  const last = pts[pts.length - 1];
  return `<svg class="trend-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="rgba(255,36,66,.22)"/><stop offset="1" stop-color="rgba(255,36,66,0)"/>
    </linearGradient></defs>
    <polygon points="${area}" fill="url(#${gid})"/>
    <polyline points="${line}" fill="none" stroke="#FF2442" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="2.2" fill="#FF2442"/>
  </svg>`;
}

/* ---------- 事件：表级 ---------- */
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

$('#tbody').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const sku = btn.closest('tr').dataset.sku;
  if (btn.dataset.act === 'trend') openTrend(sku);
  if (btn.dataset.act === 'cancel') cancelProduct(sku);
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
  btn.textContent = '采集中…';
  try {
    const r = await api('POST', '/api/collect');
    toast(`采集完成：成功 ${r.okCount}，失败 ${r.failedCount}`);
    await Promise.all([loadProducts(), loadStatus()]);
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.collecting = false;
    btn.disabled = false;
    btn.textContent = '立即采集';
  }
});

/* ---------- 添加商品弹窗 ---------- */
function openAdd() {
  $('#add-modal').hidden = false;
  $('#add-results').innerHTML = '';
  $('#add-results').hidden = true;
  setTimeout(() => $('#add-input').focus(), 50);
}
$('#btn-add').addEventListener('click', openAdd);

$('#add-submit').addEventListener('click', async () => {
  const input = $('#add-input').value.trim();
  if (!input) { toast('请先粘贴商品链接', true); return; }
  const btn = $('#add-submit');
  btn.disabled = true;
  btn.textContent = '添加中…';
  try {
    const r = await api('POST', '/api/products', { input });
    const box = $('#add-results');
    box.hidden = false;
    box.innerHTML = (r.results || []).map((row) => {
      const ok = row.ok;
      const sku = row.skuId ? ` · ${esc(row.skuId.slice(0, 10))}…` : '';
      return `<div class="result-row ${ok ? 'ok' : 'bad'}" title="${esc(row.input)}">
        <span class="ri">${ok ? '✓' : '✗'}</span>
        <span class="rt">${esc(String(row.input).slice(0, 80))}</span>
        <span class="rs">${ok ? '已添加' + sku : esc(row.reason || '添加失败')}</span>
      </div>`;
    }).join('');
    const okCount = (r.results || []).filter((x) => x.ok).length;
    if (okCount > 0) {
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

/* ---------- 趋势弹窗 ---------- */
const trend = { sku: null, data: null, metric: 'sales', range: 30, chart: null };

async function openTrend(sku) {
  trend.sku = sku;
  trend.metric = 'sales';
  trend.range = 30;
  $('#trend-modal').hidden = false;
  document.body.style.overflow = 'hidden';
  try {
    const p = state.products.find((x) => x['商品ID'] === sku) || {};
    trend.data = await api('GET', `/api/products/${sku}/history?days=365`);
    const k = trend.data.kpis || {};
    $('#t-img').src = p['商品图'] || '';
    $('#t-title').textContent = p['标题'] || sku;
    $('#t-title').href = p['商品链接'] || '#';
    $('#t-shop').textContent = `${p['店铺名'] || '—'} · 监控 ${k.monitoredDays || 0} 天 · ${(trend.data.snapshots || []).length} 个采样点`;
    $('#t-price').textContent = fmtPrice(p['价格']);
    $('#t-origin').textContent = p['原价'] != null ? fmtPrice(p['原价']) : '';
    const status = p['状态'] || '监控中';
    const sb = $('#t-status');
    sb.textContent = status;
    sb.className = BADGES[status] || 'badge badge-cancelled';
    $('#t-link').href = p['商品链接'] || '#';
    $('#t-cancel').hidden = status === '已取消';

    renderTrendKpis(p);
    renderTrendHistory();
    syncSeg('#t-metric', 'sales');
    syncSeg('#t-range', '30');
    renderChart();
  } catch (err) {
    toast(err.message, true);
    closeTrend();
  }
}

function renderTrendKpis(p) {
  const k = trend.data.kpis || {};
  const items = [
    ['日均销量', k.dailyAvg != null ? k.dailyAvg : '—', k.dailyAvg > 0],
    ['近7天增量', deltaText(k.delta7d), k.delta7d > 0],
    ['近14天增量', deltaText(k.delta14d), k.delta14d > 0],
    ['近30天增量', deltaText(k.delta30d), k.delta30d > 0],
    ['累计增幅', fmtPct(k.totalGrowthPct), k.totalGrowthPct > 0],
    ['预估近30天销售额', '¥' + fmtCn(Math.round((k.delta30d || 0) * (typeof p['价格'] === 'number' ? p['价格'] : 0))), k.delta30d > 0],
  ];
  $('#t-kpis').innerHTML = items.map(([label, val, up]) => `
    <div class="kpi">
      <span class="kpi-val ${up ? 'up' : ''}">${val}</span>
      <span class="kpi-label">${label}</span>
    </div>`).join('');
}
const deltaText = (n) => (n == null ? '—' : n > 0 ? '+' + fmtInt(n) : n < 0 ? fmtInt(n) : '0');

function renderTrendHistory() {
  const rows = (trend.data.snapshots || []).slice().reverse();
  $('#t-history').innerHTML = rows.length
    ? rows.map((s) => `<tr>
        <td>${esc(s.date)}</td>
        <td class="num">${fmtPrice(s.price)}</td>
        <td class="num num-int">${fmtInt(s.sales)}</td>
        <td class="num">${deltaCell(s.salesChange)}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="muted" style="text-align:center;padding:16px">暂无采集记录</td></tr>';
}

function syncSeg(sel, val) {
  document.querySelectorAll(`${sel} .seg-btn`).forEach((b) => {
    b.classList.toggle('on', b.dataset.v === String(val));
  });
}

function renderChart() {
  const box = $('#t-chart');
  if (!window.echarts) { box.innerHTML = '<p class="muted" style="text-align:center;padding:40px 0">图表库未加载</p>'; return; }
  if (!trend.chart) {
    trend.chart = echarts.init(box);
    window.addEventListener('resize', () => trend.chart && trend.chart.resize());
  }
  const all = trend.data.snapshots || [];
  const sliced = all.slice(-trend.range);
  const metricDef = {
    sales: { key: 'sales', name: '商品销量', color: '#FF2442' },
    fans: { key: 'fans', name: '店铺粉丝', color: '#B7791F' },
    score: { key: 'score', name: '店铺评分', color: '#0E8C63' },
  }[trend.metric];
  const dates = sliced.map((s) => s.date.slice(5).replace('-', '/'));
  const values = sliced.map((s) => (s[metricDef.key] != null ? s[metricDef.key] : null));

  trend.chart.setOption({
    grid: { left: 44, right: 16, top: 18, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#FFFCF4',
      borderColor: '#E3DAC2',
      textStyle: { color: '#241F15', fontSize: 12 },
      formatter: (params) => {
        const p = params[0];
        const raw = sliced[p.dataIndex];
        const v = p.value;
        const fmt = metricDef.key === 'sales' ? fmtInt(v) : v;
        return `<b>${raw ? raw.date : p.axisValue}</b><br>${metricDef.name}：<b>${fmt ?? '—'}</b>`;
      },
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisLine: { lineStyle: { color: '#A69C86' } },
      axisTick: { show: false },
      axisLabel: { color: '#6E6553', fontSize: 10.5 },
      boundaryGap: false,
    },
    yAxis: {
      type: 'value',
      scale: metricDef.key === 'score',
      splitLine: { lineStyle: { color: '#EDE5D1' } },
      axisLabel: {
        color: '#6E6553', fontSize: 10.5,
        formatter: (v) => (v >= 1e4 ? (v / 1e4) + '万' : v),
      },
    },
    series: [{
      name: metricDef.name,
      type: 'line',
      data: values,
      connectNulls: true,
      showSymbol: sliced.length <= 14,
      symbolSize: 5,
      itemStyle: { color: metricDef.color },
      lineStyle: { color: metricDef.color, width: 2.2 },
      areaStyle: {
        color: {
          type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [
            { offset: 0, color: metricDef.color + '33' },
            { offset: 1, color: metricDef.color + '00' },
          ],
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

$('#t-cancel').addEventListener('click', async () => {
  if (!trend.sku) return;
  if (!confirm('取消监控后不再每日采集该商品（历史数据保留，可重新添加恢复）')) return;
  try {
    await api('DELETE', `/api/products/${trend.sku}`);
    toast('已取消监控');
    closeTrend();
    await loadProducts();
  } catch (err) {
    toast(err.message, true);
  }
});

function closeTrend() {
  $('#trend-modal').hidden = true;
  document.body.style.overflow = '';
  if (trend.chart) { trend.chart.dispose(); trend.chart = null; }
  trend.sku = null;
  trend.data = null;
}

/* ---------- 弹窗通用关闭 ---------- */
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) {
      m.hidden = true;
      if (m.id === 'trend-modal') closeTrend();
    }
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('.modal:not([hidden])').forEach((m) => {
    m.hidden = true;
    if (m.id === 'trend-modal') closeTrend();
  });
});

/* ---------- 取消（表格行） ---------- */
async function cancelProduct(sku) {
  if (!confirm('取消监控后不再每日采集该商品（历史数据保留，可重新添加恢复）')) return;
  try {
    await api('DELETE', `/api/products/${sku}`);
    toast('已取消监控');
    await loadProducts();
  } catch (err) {
    toast(err.message, true);
  }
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

/* ---------- 启动 ---------- */
(async function init() {
  try {
    await Promise.all([loadStatus(), loadProducts()]);
  } catch (err) {
    toast('加载失败：' + err.message, true);
  }
  setInterval(loadStatus, 60e3);
})();
