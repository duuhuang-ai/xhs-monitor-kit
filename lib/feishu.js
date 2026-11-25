'use strict';

/**
 * 飞书多维表格（Bitable）客户端。
 * - 纯逻辑部分（schema/字段映射/token 过期判断）可单测
 * - 网络部分走 Open API（open.feishu.cn），需要自建应用凭证
 * 凭证只存在服务端内存与 .env，绝不下发前端。
 */

const OPEN_API = 'https://open.feishu.cn/open-apis';
const TOKEN_PATH = '/auth/v3/tenant_access_token/internal';
const BITABLE = '/bitable/v1/apps';

const FEISHU_FIELD = {
  TEXT: 1,
  NUMBER: 2,
  SINGLE_SELECT: 3,
  DATETIME: 5,
};

/** 表 schema：setup 与 ensureTables 共用（单一来源） */
function buildTablesSchema() {
  const num = (name) => ({ field_name: name, type: FEISHU_FIELD.NUMBER });
  const text = (name) => ({ field_name: name, type: FEISHU_FIELD.TEXT });
  const dt = (name) => ({
    field_name: name,
    type: FEISHU_FIELD.DATETIME,
    property: { date_formatter: 'yyyy-MM-dd HH:mm', auto_fill: false },
  });

  return [
    {
      name: '商品',
      fields: [
        text('商品ID'),
        text('商品链接'),
        text('标题'),
        text('商品图'),
        text('店铺名'),
        text('店铺ID'),
        num('价格'),
        num('原价'),
        num('店铺评分'),
        num('店铺粉丝'),
        num('店铺已售'),
        num('最新销量'),
        num('最近新增'),
        text('最近新增区间'),
        num('新增销量占比'),
        num('日均销量'),
        num('近7天增量'),
        num('近14天增量'),
        num('近30天增量'),
        num('累计增幅'),
        num('监控天数'),
        {
          field_name: '状态',
          type: FEISHU_FIELD.SINGLE_SELECT,
          property: {
            options: ['监控中', '已下架', '采集失败', '已取消'].map((name) => ({ name })),
          },
        },
        dt('添加时间'),
        dt('最近更新'),
      ],
    },
    {
      name: '采集记录',
      fields: [
        text('记录ID'),
        text('商品ID'),
        // Ruling: 采集日期用文本 YYYY-MM-DD（与记录ID同源、KPI 直接消费、规避时区/时间戳坑）
        text('采集日期'),
        num('价格'),
        num('销量'),
        num('销量变化'),
        num('店铺已售'),
        num('店铺粉丝'),
        num('店铺评分'),
      ],
    },
  ];
}

/** token 缓存距过期 < 5 分钟（或无缓存）→ 视为过期需刷新 */
function isTokenExpired(cached, now = Date.now()) {
  if (!cached || !cached.token) return true;
  return now >= cached.expire - 5 * 60 * 1000;
}

/** 快照记录幂等键 */
function snapshotId(skuId, date) {
  return `${skuId}-${date}`;
}

const { GOODS_LINK } = require('./xhs.js');

/** ProductRaw + KPI → 商品表 fields（null 字段省略，飞书不接受 null） */
function productToFields(product, kpis, { now = Date.now(), status = '监控中' } = {}) {
  const fields = {
    商品ID: product.skuId,
    商品链接: GOODS_LINK(product.skuId),
    标题: product.title,
    商品图: product.images && product.images[0] ? product.images[0] : '',
    店铺名: product.shopName,
    店铺ID: product.shopId,
    价格: product.price,
    最新销量: kpis.latestSales,
    最近新增: kpis.recentDelta,
    最近新增区间: kpis.recentPeriodText,
    新增销量占比: kpis.recentDeltaRatio,
    日均销量: kpis.dailyAvg,
    近7天增量: kpis.delta7d,
    近14天增量: kpis.delta14d,
    近30天增量: kpis.delta30d,
    累计增幅: kpis.totalGrowthPct,
    监控天数: kpis.monitoredDays,
    状态: status,
    添加时间: now,
    最近更新: now,
  };
  if (product.originPrice != null) fields['原价'] = product.originPrice;
  if (product.shopScore != null) fields['店铺评分'] = product.shopScore;
  if (product.shopFans != null) fields['店铺粉丝'] = product.shopFans;
  if (product.shopTotalSales != null) fields['店铺已售'] = product.shopTotalSales;
  return fields;
}

/** 快照 → 采集记录表 fields */
function snapshotToFields(snapshot) {
  return {
    记录ID: snapshotId(snapshot.skuId, snapshot.date),
    商品ID: snapshot.skuId,
    采集日期: snapshot.date,
    价格: snapshot.price,
    销量: snapshot.sales,
    销量变化: snapshot.salesChange,
    店铺已售: snapshot.shopTotalSales,
    店铺粉丝: snapshot.fans,
    店铺评分: snapshot.score,
  };
}

/** 剔除 null/undefined 值（飞书写入约束） */
function cleanFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

class FeishuClient {
  /**
   * @param {object} env {appId, appSecret, baseAppToken, productsTableId?, snapshotsTableId?}
   */
  constructor(env = {}) {
    this.appId = env.appId || process.env.FEISHU_APP_ID;
    this.appSecret = env.appSecret || process.env.FEISHU_APP_SECRET;
    this.baseAppToken = env.baseAppToken || process.env.BASE_APP_TOKEN;
    this.productsTableId = env.productsTableId || process.env.TABLE_PRODUCTS_ID;
    this.snapshotsTableId = env.snapshotsTableId || process.env.TABLE_SNAPSHOTS_ID;
    this._tokenCache = null; // {token, expire(ms)}
    this._fetch = env.fetchImpl || fetch; // 测试可注入
  }

  assertConfigured() {
    const missing = [];
    if (!this.appId) missing.push('FEISHU_APP_ID');
    if (!this.appSecret) missing.push('FEISHU_APP_SECRET');
    if (!this.baseAppToken) missing.push('BASE_APP_TOKEN');
    if (missing.length) {
      throw new Error(`飞书配置缺失: ${missing.join(', ')}（请先运行 node setup.js）`);
    }
  }

  /** 获取/缓存 tenant_access_token（自动提前 5 分钟刷新） */
  async getToken() {
    if (!isTokenExpired(this._tokenCache)) {
      return this._tokenCache.token;
    }
    const res = await this._fetch(`${OPEN_API}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
    });
    const json = await res.json();
    if (json.code !== 0) {
      throw new Error(`获取飞书 token 失败: ${json.code} ${json.msg}`);
    }
    this._tokenCache = {
      token: json.tenant_access_token,
      expire: Date.now() + json.expire * 1000,
    };
    return this._tokenCache.token;
  }

  async api(method, path, body) {
    const token = await this.getToken();
    const res = await this._fetch(`${OPEN_API}${BITABLE}/${this.baseAppToken}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json();
    if (json.code !== 0) {
      const err = new Error(`飞书 API ${method} ${path} 失败: ${json.code} ${json.msg}`);
      err.feishuCode = json.code;
      throw err;
    }
    return json.data;
  }

  /** 确保两张表存在（同名复用），返回 table ids */
  async ensureTables() {
    this.assertConfigured();
    const data = await this.api('GET', '/tables?page_size=100');
    const existing = new Map((data.items || []).map((t) => [t.name, t.table_id]));
    const schema = buildTablesSchema();
    const out = {};
    for (const table of schema) {
      if (existing.has(table.name)) {
        out[table.name] = existing.get(table.name);
        continue;
      }
      const created = await this.api('POST', '/tables', {
        table: { name: table.name, fields: table.fields },
      });
      out[table.name] = created.table_id;
    }
    this.productsTableId = out['商品'];
    this.snapshotsTableId = out['采集记录'];
    return { productsTableId: out['商品'], snapshotsTableId: out['采集记录'] };
  }

  /** 分页拉全量记录（records/list） */
  async listRecords(tableId) {
    const items = [];
    let pageToken = '';
    do {
      const q = `/tables/${tableId}/records?page_size=500${pageToken ? `&page_token=${pageToken}` : ''}`;
      const data = await this.api('GET', q);
      items.push(...(data.items || []));
      pageToken = data.has_more ? data.page_token : '';
    } while (pageToken);
    return items;
  }

  /** 按等值条件搜索（records/search，分页拉全） */
  async searchRecords(tableId, conditions) {
    const items = [];
    let pageToken = '';
    do {
      const data = await this.api(
        'POST',
        `/tables/${tableId}/records/search?page_size=500${pageToken ? `&page_token=${pageToken}` : ''}`,
        {
          automatic_fields: false,
          filter: {
            conjunction: 'and',
            conditions,
          },
        }
      );
      items.push(...(data.items || []));
      pageToken = data.has_more ? data.page_token : '';
    } while (pageToken);
    return items;
  }

  /** 商品表全量 */
  async listProducts() {
    return this.listRecords(this.productsTableId);
  }

  /** 某商品全部快照（按商品ID 等值过滤） */
  async listSnapshots(skuId) {
    return this.searchRecords(this.snapshotsTableId, [
      { field_name: '商品ID', operator: 'is', value: [skuId] },
    ]);
  }

  async createRecord(tableId, fields) {
    const data = await this.api('POST', `/tables/${tableId}/records`, {
      fields: cleanFields(fields),
    });
    return data.record;
  }

  async updateRecord(tableId, recordId, fields) {
    await this.api('PUT', `/tables/${tableId}/records/${recordId}`, {
      fields: cleanFields(fields),
    });
    return recordId;
  }

  /** 幂等写商品行：按 商品ID 搜，存在则更新 */
  async upsertProduct(fields) {
    const hits = await this.searchRecords(this.productsTableId, [
      { field_name: '商品ID', operator: 'is', value: [fields['商品ID']] },
    ]);
    if (hits.length > 0) {
      return this.updateRecord(this.productsTableId, hits[0].record_id, fields);
    }
    const rec = await this.createRecord(this.productsTableId, fields);
    return rec.record_id;
  }

  /** 幂等写快照行：按 记录ID 搜，存在则更新（同日重采不重复） */
  async upsertSnapshot(fields) {
    const hits = await this.searchRecords(this.snapshotsTableId, [
      { field_name: '记录ID', operator: 'is', value: [fields['记录ID']] },
    ]);
    if (hits.length > 0) {
      return this.updateRecord(this.snapshotsTableId, hits[0].record_id, fields);
    }
    const rec = await this.createRecord(this.snapshotsTableId, fields);
    return rec.record_id;
  }

  /** 更新商品状态（取消监控/下架/失败标记） */
  async updateProductStatus(skuId, status) {
    const hits = await this.searchRecords(this.productsTableId, [
      { field_name: '商品ID', operator: 'is', value: [skuId] },
    ]);
    if (hits.length === 0) return null;
    return this.updateRecord(this.productsTableId, hits[0].record_id, {
      状态: status,
      最近更新: Date.now(),
    });
  }
}

module.exports = {
  FEISHU_FIELD,
  buildTablesSchema,
  isTokenExpired,
  snapshotId,
  productToFields,
  snapshotToFields,
  cleanFields,
  FeishuClient,
};
