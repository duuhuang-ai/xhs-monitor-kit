#!/usr/bin/env node
'use strict';

/**
 * 一次性初始化：验证授权码 → 建表 → 写 .env
 *
 * 用法（推荐，适合 AI 代理执行）：
 *   node setup.js --url https://xxx.feishu.cn/base/xxxx --token pt-xxxx
 *
 * 交互式（人类直接运行）：
 *   node setup.js
 *
 * 前置（用户手动，约 1 分钟）：
 *   1. 飞书「云盘」→ 新建 → 多维表格（地址栏必须是 /base/ 开头；
 *      从「云文档主页」新建会进知识库得到 /wiki/ 链接，不可用）
 *   2. 打开该表格 → 顶栏「插件」→ 面板底部「自定义插件」→「获取授权码」
 *      → 勾选「启用授权码」→ 复制
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');

const { FeishuClient, buildTablesSchema } = require('./lib/feishu.js');

const ENV_PATH = path.join(__dirname, '.env');

/** 解析用户粘贴的 Base 链接 / 裸 appToken */
function parseBaseLink(input) {
  const s = String(input || '').trim();
  if (!s) throw new Error('无法识别：内容为空');
  const m = s.match(/\/base\/([A-Za-z0-9]+)/);
  if (m) return { appToken: m[1] };
  if (/^\/wiki\//.test(s) || s.includes('/wiki/')) {
    throw new Error(
      '检测到 /wiki/ 知识库链接，无法使用。请改为在「云盘」新建多维表格（新建到 我的文件夹），' +
      '使浏览器地址栏以 /base/ 开头，然后把新链接发来。'
    );
  }
  // 裸 appToken（base64 风格，长度 ≥10）
  if (/^[A-Za-z0-9]{10,}$/.test(s)) return { appToken: s };
  throw new Error(`无法识别为多维表格链接：${s.slice(0, 60)}`);
}

/** 生成 .env 内容（保留未知键的顺序合并） */
function mergeEnv(existingContent, updates) {
  const lines = String(existingContent || '').split('\n');
  const out = [];
  const seen = new Set();
  for (const line of lines) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
      out.push(`${m[1]}=${updates[m[1]]}`);
      seen.add(m[1]);
    } else if (m) {
      out.push(line);
      seen.add(m[1]);
    } else if (line.trim() !== '') {
      out.push(line); // 注释等原样保留
    }
  }
  for (const [k, v] of Object.entries(updates)) {
    if (!seen.has(k)) out.push(`${k}=${v}`);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function buildEnvContent(cfg) {
  return mergeEnv(
    '',
    {
      PERSONAL_BASE_TOKEN: cfg.personalBaseToken,
      BASE_APP_TOKEN: cfg.baseAppToken,
      TABLE_PRODUCTS_ID: cfg.productsTableId,
      TABLE_SNAPSHOTS_ID: cfg.snapshotsTableId,
      PORT: cfg.port || 5666,
      DAILY_HOUR: cfg.dailyHour != null ? cfg.dailyHour : 9,
    }
  );
}

/** 删除新建 Base 自带的引导表「数据表」（单列「文本」且记录全空才算，防误删） */
async function removeDefaultTable(client) {
  const data = await client.api('GET', '/tables?page_size=100');
  const victim = (data.items || []).find((t) => t.name === '数据表');
  if (!victim) return null;
  const fields = await client.api('GET', `/tables/${victim.table_id}/fields?page_size=20`);
  const fieldItems = fields.items || [];
  if (!(fieldItems.length === 1 && fieldItems[0].field_name === '文本')) return null;
  const recs = await client.api('GET', `/tables/${victim.table_id}/records?page_size=100`);
  const nonEmpty = (recs.items || []).some((r) => Object.keys(r.fields || {}).length > 0);
  if (nonEmpty) return null;
  await client.api('DELETE', `/tables/${victim.table_id}`);
  return victim.table_id;
}

async function ask(rl, question) {
  const answer = (await rl.question(question)).trim();
  if (!answer) throw new Error('输入为空，已中止。重新运行 node setup.js');
  return answer;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : null;
  };

  let url = arg('url');
  let token = arg('token');

  if (!url || !token) {
    console.log('飞书选品监控 · 初始化向导');
    console.log('（参数化运行：node setup.js --url <Base链接> --token <授权码>）\n');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!url) url = await ask(rl, '多维表格链接（地址栏以 /base/ 开头）: ');
      if (!token) token = await ask(rl, '授权码（表格内 插件 → 自定义插件 → 获取授权码）: ');
    } finally {
      rl.close();
    }
  }

  const { appToken } = parseBaseLink(url);
  if (/\s/.test(token)) throw new Error('授权码含有空白字符，请完整复制');

  const client = new FeishuClient({ personalBaseToken: token, baseAppToken: appToken });

  // 先验证凭证（快速失败，给出可操作的错误提示）
  try {
    await client.api('GET', '/tables?page_size=1');
  } catch (err) {
    if (err.feishuCode) {
      throw new Error(
        `授权码或链接校验失败（code ${err.feishuCode}）。` +
        '请确认：①链接与授权码来自同一个表格；②授权码在 插件 → 获取授权码 中处于启用状态。'
      );
    }
    throw err;
  }

  console.log('✓ 授权码有效');
  const ids = await client.ensureTables();
  console.log(`✓ 表结构就绪：商品 / 采集记录`);

  const removed = await removeDefaultTable(client);
  if (removed) console.log('✓ 已清理初始引导表「数据表」');

  const content = buildEnvContent({
    personalBaseToken: token,
    baseAppToken: appToken,
    productsTableId: ids.productsTableId,
    snapshotsTableId: ids.snapshotsTableId,
  });
  if (fs.existsSync(ENV_PATH)) {
    const merged = mergeEnv(fs.readFileSync(ENV_PATH, 'utf8'), {
      PERSONAL_BASE_TOKEN: token,
      BASE_APP_TOKEN: appToken,
      TABLE_PRODUCTS_ID: ids.productsTableId,
      TABLE_SNAPSHOTS_ID: ids.snapshotsTableId,
    });
    fs.copyFileSync(ENV_PATH, `${ENV_PATH}.bak`);
    fs.writeFileSync(ENV_PATH, merged);
    console.log('✓ 已更新 .env（旧文件备份为 .env.bak）');
  } else {
    fs.writeFileSync(ENV_PATH, content);
    console.log('✓ 已生成 .env');
  }

  console.log('\n初始化完成！下一步：');
  console.log('  npm start        # 启动本地页面（http://localhost:5666）');
  console.log('  npm run collect  # 手动跑一次采集（验证数据链路）');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  });
}

module.exports = { parseBaseLink, buildEnvContent, mergeEnv };
