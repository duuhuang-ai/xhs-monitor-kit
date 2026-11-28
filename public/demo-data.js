/* 选品监控台 · 演示数据（截图用）
 * 加载于 app.js 之前：拦截所有 /api/* 请求，返回本地生成的示例商品。
 * 不触网、不写飞书；增删改请求一律返回假成功，可随意点按截图。
 * KPI 与分类判定照抄 lib/kpi.js / lib/categories.js 的语义，保证数字自洽。
 */
'use strict';
(function () {
  /* ---------- KPI 迷你移植（与 lib/kpi.js 同语义） ---------- */
  const MS = 86400000;
  const pd = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

  function normalize(snaps) {
    const withMs = snaps.map((s) => ({ ...s, ms: pd(s.date) })).filter((s) => s.ms != null && Number.isFinite(s.sales));
    withMs.sort((a, b) => a.ms - b.ms);
    const out = [];
    for (const s of withMs) {
      if (out.length && out[out.length - 1].ms === s.ms) out[out.length - 1] = s;
      else out.push(s);
    }
    return out;
  }
  function snapshotOnOrBefore(sorted, targetMs) {
    let found = null;
    for (const s of sorted) { if (s.ms <= targetMs) found = s; else break; }
    return found || sorted[0];
  }
  function baseSalesAt(snaps, days) {
    const sorted = normalize(snaps);
    if (!sorted.length) return null;
    const anchor = sorted[sorted.length - 1];
    return snapshotOnOrBefore(sorted, anchor.ms - (days - 1) * MS).sales;
  }
  function deltaSinceDays(snaps, days) {
    const sorted = normalize(snaps);
    if (!sorted.length) return 0;
    const anchor = sorted[sorted.length - 1];
    return anchor.sales - snapshotOnOrBefore(sorted, anchor.ms - (days - 1) * MS).sales;
  }
  const round2 = (x) => Math.round(x * 100) / 100;
  function computeKpis(snaps) {
    const sorted = normalize(snaps);
    if (!sorted.length) return null;
    const latest = sorted[sorted.length - 1];
    const first = sorted[0];
    const monitoredDays = Math.round((latest.ms - first.ms) / MS);
    let prev = null;
    for (let i = sorted.length - 2; i >= 0; i--) { if (sorted[i].ms < latest.ms) { prev = sorted[i]; break; } }
    const recentDelta = prev ? latest.sales - prev.sales : 0;
    const totalDelta = latest.sales - first.sales;
    return {
      latestSales: latest.sales,
      latestPrice: latest.price ?? null,
      recentDelta,
      recentPeriodText: prev ? `${prev.date} 至 ${latest.date} · 跨${Math.round((latest.ms - prev.ms) / MS)}天` : '',
      recentDeltaRatio: latest.sales > 0 ? round2(recentDelta / latest.sales) : 0,
      dailyAvg: monitoredDays > 0 ? round2(totalDelta / monitoredDays) : 0,
      delta7d: deltaSinceDays(snaps, 7),
      delta14d: deltaSinceDays(snaps, 14),
      delta30d: deltaSinceDays(snaps, 30),
      totalGrowthPct: first.sales > 0 ? round2(totalDelta / first.sales) : 0,
      monitoredDays,
      snapshotCount: sorted.length,
    };
  }
  function isLowFanHit(f) {
    if (f['状态'] !== '监控中') return false;
    const fans = Number(f['店铺粉丝']); const sales = Number(f['最新销量']);
    return Number.isFinite(fans) && Number.isFinite(sales) && fans >= 1 && fans <= 999 && sales >= fans * 3;
  }
  function isRisingHit(f, snaps) {
    if (f['状态'] !== '监控中') return false;
    const k = computeKpis(snaps);
    if (!k || k.monitoredDays < 27) return false;
    if (!(k.delta14d > 70)) return false;
    const b14 = baseSalesAt(snaps, 14); const b28 = baseSalesAt(snaps, 28);
    if (b14 == null || b28 == null) return false;
    const prev14 = b14 - b28;
    return prev14 > 0 ? k.delta14d / prev14 - 1 > 0.10 : k.delta14d > 0;
  }

  /* ---------- 示例商品：seed + 每日增量函数 ---------- */
  const END = Date.UTC(2026, 10, 28); // 锚点 2026-11-28
  function buildSeries(n, seed, incAt) {
    const snaps = [];
    let sales = seed;
    for (let i = 0; i < n; i++) {
      const date = iso(END - (n - 1 - i) * MS);
      snaps.push({ date, sales });
      sales += incAt(i + 1);
    }
    return snaps;
  }
  // 增量形态：平坦 flat(a) / 两段 step(a,b,at) / 爬坡 ramp(a,b,at)（线性加速）
  const flat = (a) => () => a;
  const step = (a, b, at) => (i) => (i > at ? b : a);
  const rampUp = (a, b, at) => (i) => (i <= at ? a : Math.min(b, a + (i - at) * ((b - a) / 10)));

  const CATALOG = [
    { sku: 'a1f0c8d2e3b4a59687a8b9c0d1e2f3', title: '免手洗平板拖把懒人神器家用一拖净干湿两用', shop: '懒人好物严选的店', shopSold: 15800, fans: 865, score: 4.8, price: 29.9, orig: 39.9, status: '监控中', seed: 9800, n: 32, inc: step(40, 132, 18) },
    { sku: 'b2e7f1a3c4d5e60798a9b0c1d2e3f4a', title: '纯棉浴巾家用大号加厚吸水裹身洗澡巾', shop: '棉品家居旗舰店的店', shopSold: 9600, fans: 1200, score: 4.9, price: 39.9, orig: 59.9, status: '监控中', seed: 15200, n: 30, inc: step(88, 114, 16) },
    { sku: 'c3d8e2f4a5b6c71809a1b2c3d4e5f6', title: '珊瑚绒干发帽吸水不掉毛加厚包头裹发巾', shop: '朵朵优选好物的店', shopSold: 21000, fans: 3260, score: 4.7, price: 19.9, orig: null, status: '监控中', seed: 5800, n: 20, inc: flat(30) },
    { sku: 'd4e9f3a5b6c7d82901a2b3c4d5e6f7', title: '粘毛器滚筒除毛神器衣服去毛粘毛纸筒装', shop: '洁净小铺严选的店', shopSold: 3200, fans: 386, score: 4.8, price: 12.9, orig: null, status: '监控中', seed: 1800, n: 12, inc: flat(25) },
    { sku: 'e5f0a4b6c7d8e93012b3c4d5e6f7a8', title: '睫毛精双眼皮贴隐形自然防水持久定型', shop: '素颜好物研究所的店', shopSold: 5200, fans: 758, score: 4.9, price: 21.9, orig: 29.9, status: '监控中', seed: 2000, n: 29, inc: step(26, 40, 15) },
    { sku: 'f6a1b5c7d8e9f04123c4d5e6f7a8b9', title: '大容量收纳箱折叠搬家整理袋家用收纳盒', shop: '收纳美学馆的店', shopSold: 36000, fans: 5420, score: 4.6, price: 35.8, orig: null, status: '监控中', seed: 8600, n: 26, inc: flat(55) },
    { sku: 'a7b2c6d8e9f0a15234d5e6f7a8b9c0', title: '雾面哑光唇泥小众色号显白不易脱色', shop: '彩妆研究所的店', shopSold: 8800, fans: 2100, score: 4.8, price: 15.9, orig: 19.9, status: '监控中', seed: 3600, n: 9, inc: flat(40) },
    { sku: 'b8c3d7e9f0a1b26345e6f7a8b9c0d1', title: '加绒雪地袜秋冬保暖兔毛堆堆袜女外穿', shop: '暖冬织物的店', shopSold: 41500, fans: 4480, score: 4.7, price: 9.9, orig: null, status: '监控中', seed: 7300, n: 16, inc: flat(60) },
    { sku: 'c9d4e8f0a1b2c37456f7a8b9c0d1e2', title: '便携折叠手机支架桌面直播懒人支杆', shop: '数码小站严选的店', shopSold: 6800, fans: 1730, score: 4.5, price: 18.9, orig: null, status: '采集失败', seed: 2960, n: 5, inc: flat(50) },
    { sku: 'd0e5f9a1b2c3d48567a8b9c0d1e2f3', title: '316不锈钢保温杯高颜值大容量女便携', shop: '轻生活家居的店', shopSold: 12000, fans: 2900, score: 4.8, price: 59.0, orig: 79.0, status: '已下架', seed: 9400, n: 12, inc: flat(80) },
  ];

  /* ---------- 组装商品行（字段名与真实接口逐一对齐） ---------- */
  const NOW = Date.now();
  const PRODUCTS = CATALOG.map((c, idx) => {
    const snaps = buildSeries(c.n, c.seed, c.inc);
    const k = computeKpis(snaps);
    const fields = {
      '价格': c.price,
      '商品ID': c.sku,
      '商品链接': `https://www.xiaohongshu.com/goods-detail/${c.sku}`,
      '店铺ID': String(9100000000000000 + idx * 137),
      '店铺名': c.shop,
      '店铺已售': c.shopSold,
      '店铺粉丝': c.fans,
      '店铺评分': c.score,
      '新增销量占比': k.recentDeltaRatio,
      '日均销量': k.dailyAvg,
      '最新销量': k.latestSales,
      '最近新增': k.recentDelta,
      '最近新增区间': k.recentPeriodText,
      '最近更新': NOW - (18 + idx * 7) * 60e3,
      '标题': c.title,
      '添加时间': Date.parse(snaps[0].date + 'T10:00:00+08:00'),
      '状态': c.status,
      '监控天数': k.monitoredDays,
      '累计增幅': k.totalGrowthPct,
      '近14天增量': k.delta14d,
      '近30天增量': k.delta30d,
      '近7天增量': k.delta7d,
      sparkline30d: snaps.slice(-30).map((s) => ({ date: s.date, sales: s.sales })),
    };
    if (c.orig != null) fields['原价'] = c.orig;
    fields.lowFanHit = isLowFanHit(fields);
    fields.risingHit = isRisingHit(fields, snaps);
    return { fields, snaps, k };
  });

  /* ---------- 演态数据 ---------- */
  const STATUS_OBJ = {
    lastCollectAt: NOW - 32 * 60e3,
    nextRunAt: new Date(new Date().setHours(33, 0, 0, 0)).toISOString(), // 明天 09:00
    config: { dailyHour: 9, port: 5666, baseAppToken: '演示数据', baseAppUrl: 'https://feishu.cn/base/demo0000000000000000' },
  };
  const ALERTS = { enabled: true, webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-0000-0000-0000', metric: 'growth7d', threshold: 300 };

  function historyFor(sku) {
    const p = PRODUCTS.find((x) => x.fields['商品ID'] === sku);
    if (!p) return null;
    const snapshots = p.snaps.map((s, i) => ({
      date: s.date,
      price: p.fields['价格'],
      sales: s.sales,
      salesChange: i === 0 ? 0 : s.sales - p.snaps[i - 1].sales,
      fans: p.fields['店铺粉丝'] - (p.snaps.length - 1 - i),
      score: p.fields['店铺评分'],
    }));
    return { snapshots, kpis: { ...p.k } };
  }

  /* ---------- fetch 拦截 ---------- */
  const realFetch = typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : null;
  const json = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: { 'content-type': 'application/json' } });

  window.fetch = function demoFetch(path, opts) {
    const url = String(path);
    const method = (opts && opts.method) || 'GET';
    if (!url.startsWith('/api/')) return realFetch(path, opts);

    let m;
    if (url === '/api/status' && method === 'GET') return Promise.resolve(json(STATUS_OBJ));
    if (url === '/api/products' && method === 'GET') return Promise.resolve(json({ products: PRODUCTS.map((p) => p.fields), lastCollectAt: STATUS_OBJ.lastCollectAt }));
    if (url === '/api/products' && method === 'POST') return Promise.resolve(json({ ok: true, okCount: 1, failedCount: 0, errors: [] }));
    if ((m = /^\/api\/products\/([^/?]+)\/history/.exec(url)) && method === 'GET') {
      const h = historyFor(m[1]);
      return Promise.resolve(h ? json(h) : json({ error: '演示数据中无此商品' }, 404));
    }
    if ((m = /^\/api\/products\/([^/?]+)/.exec(url)) && method === 'DELETE') return Promise.resolve(json({ ok: true }));
    if (url === '/api/collect' && method === 'POST') return Promise.resolve(json({ ok: true, okCount: 8, failedCount: 0, errors: [], lastCollectAt: Date.now(), alertsSent: 1, alertsFailed: 0 }));
    if (url === '/api/alerts/settings' && method === 'GET') return Promise.resolve(json({ settings: ALERTS }));
    if (url === '/api/alerts/settings' && method === 'PUT') {
      let body = {}; try { body = JSON.parse(opts.body); } catch { /* 忽略 */ }
      return Promise.resolve(json({ ok: true, settings: { ...ALERTS, ...body } }));
    }
    if (url === '/api/alerts/test' && method === 'POST') return Promise.resolve(json({ ok: true }));
    return Promise.resolve(json({ error: '演示模式不支持该请求' }, 404));
  };

  console.info('[演示模式] 示例数据已生效：仅用于截图预览，所有操作只在本页，不写飞书多维表格。');
})();
