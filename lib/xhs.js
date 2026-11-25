'use strict';

/**
 * 小红书商城商品数据采集（无鉴权 H5 API）。
 * 数据源（2026-11-25 实测，无需 cookie/签名）：
 *   GET https://mall.xiaohongshu.com/api/store/jpd/edith/detail/h5/toc?version=0.0.5&item_id={skuId}
 * 响应路径：data.template_data[0] 的 sellerH5 / descriptionH5 / priceH5 / carouselH5。
 */

const API_BASE =
  'https://mall.xiaohongshu.com/api/store/jpd/edith/detail/h5/toc?version=0.0.5';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 生成商品采集 API 地址 */
function XHS_API_URL(skuId) {
  return `${API_BASE}&item_id=${encodeURIComponent(skuId)}`;
}

/** 生成商品页链接 */
function GOODS_LINK(skuId) {
  return `https://www.xiaohongshu.com/goods-detail/${skuId}`;
}

class XhsProductNotFoundError extends Error {
  constructor(skuId, msg = 'item not found') {
    super(`商品不存在或已下架 (${skuId}): ${msg}`);
    this.name = 'XhsProductNotFoundError';
    this.skuId = skuId;
  }
}

/**
 * 解析中文格式化数字："已售 1.6万" → 16000，"粉丝数 5335" → 5335，
 * "已售 9800+" → 9800。无法解析返回 null。
 * 取字符串中最后一个「数字(+单位)」组合——销量/粉丝字段的数字总是位于句尾。
 */
function parseCnNumber(text) {
  if (typeof text !== 'string' || !text) return null;
  const matches = text.match(/(\d[\d,]*(?:\.\d+)?)\s*(亿|万|千|百)?/g);
  if (!matches || matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const m = last.match(/^(\d[\d,]*(?:\.\d+)?)\s*(亿|万|千|百)?/);
  if (!m) return null;
  let num = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const unit = m[2];
  if (unit === '亿') num *= 1e8;
  else if (unit === '万') num *= 1e4;
  else if (unit === '千') num *= 1e3;
  else if (unit === '百') num *= 100;
  return Math.round(num);
}

const SKU_HEX = /^[0-9a-f]{24,26}$/i;
const PATTERNS = [
  { re: /(?:xiaohongshu\.com\/)?goods-detail\/([0-9a-f]{16,32})/i, kind: 'goods-detail 链接' },
  { re: /(?:xiaohongshu\.com\/)?\/goods\/([0-9a-f]{16,32})/i, kind: 'goods 链接' },
  { re: /item_id=([0-9a-f]{16,32})/i, kind: 'item_id 参数' },
];
const SHOP_LINK_RE = /(?:^|\s|\/\/)(?:www\.|mall\.)?xiaohongshu\.com\/(?:user\/profile|store)\b/i;

/**
 * 解析多行用户输入（商品链接 / 分享文案 / 裸 SKU ID）。
 * 仅接受商品；店铺链接与其他无法识别的行进入 errors 并给出原因。
 */
function parseInput(input) {
  const skuIds = [];
  const errors = [];
  const seen = new Set();
  const lines = String(input || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  for (const line of lines) {
    const sku = extractSku(line);
    if (sku) {
      if (!seen.has(sku)) {
        seen.add(sku);
        skuIds.push(sku);
      }
      continue;
    }
    if (SHOP_LINK_RE.test(line)) {
      errors.push({ input: line, reason: '这是店铺链接，仅支持商品链接' });
    } else if (/^[0-9a-f]{8,}$/i.test(line)) {
      errors.push({ input: line, reason: '不是有效的商品 ID（长度不符）' });
    } else {
      errors.push({ input: line, reason: '无法识别为商品链接，请粘贴商品链接或商品 ID' });
    }
  }
  return { skuIds, errors };
}

function extractSku(line) {
  for (const { re } of PATTERNS) {
    const m = line.match(re);
    if (m) return m[1].toLowerCase();
  }
  if (SKU_HEX.test(line)) return line.toLowerCase();
  return null;
}

/** 网络层：fetch + 2 次重试（退避 2s/4s）。602 等业务错误不重试。 */
async function fetchJsonWithRetry(url, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(2000 * Math.pow(2, attempt));
      }
    }
  }
  throw lastErr;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 抓取单个商品。返回 ProductRaw：
 * { skuId, title, price, originPrice, sales, shopId, shopName, shopScore,
 *   shopFans, shopTotalSales, images: string[] }
 */
async function fetchProduct(skuId) {
  const json = await fetchJsonWithRetry(XHS_API_URL(skuId));
  const t = json?.data?.template_data?.[0];
  if (!t || json.success === false || json.error_code) {
    throw new XhsProductNotFoundError(skuId, json?.msg || 'empty payload');
  }
  const seller = t.sellerH5 || {};
  const desc = t.descriptionH5 || {};
  const priceH5 = t.priceH5 || {};
  const deal = priceH5.dealPrice && typeof priceH5.dealPrice.price === 'number'
    ? priceH5.dealPrice
    : null;
  const price = deal ? deal.price : (priceH5.highlightPrice ?? 0);
  const originPrice = deal ? (priceH5.highlightPrice ?? null) : null;
  const images = ((t.carouselH5 || {}).images || [])
    .map((img) => (img && img.url ? img.url : ''))
    .filter(Boolean)
    .map((u) => (u.startsWith('//') ? `https:${u}` : u));

  return {
    skuId,
    title: desc.name || '',
    price,
    originPrice,
    sales: parseCnNumber(priceH5.itemAnalysisDataText || '') ?? 0,
    shopId: seller.id || '',
    shopName: seller.name || '',
    shopScore: Number(seller.sellerScore) || 0,
    shopFans: parseCnNumber(seller.fansAmount || '') ?? 0,
    shopTotalSales: parseCnNumber(seller.salesVolume || '') ?? 0,
    images,
  };
}

module.exports = {
  XHS_API_URL,
  GOODS_LINK,
  XhsProductNotFoundError,
  parseCnNumber,
  parseInput,
  fetchProduct,
};
