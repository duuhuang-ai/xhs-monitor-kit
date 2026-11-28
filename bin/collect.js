'use strict';

/**
 * 采集 CLI。
 * 用法：
 *   node bin/collect.js --once                 # 正式采集一轮（写入飞书，需 .env）
 *   node bin/collect.js --once --dry-run       # 只抓取打印，不写飞书
 *   node bin/collect.js --once --dry-run --sku <id> [<id>...] --out <file.json>
 */

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');

const { fetchProduct, XhsProductNotFoundError } = require('../lib/xhs.js');

function parseCliArgv(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      once: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      sku: { type: 'string', multiple: true, short: 's' },
      out: { type: 'string' },
    },
    allowPositionals: true,
  });
  // 兼容两种写法：--sku a --sku b（parseArgs multiple 语义）与 --sku a b（直觉写法，
  // 其中 b 会被当作 positional）。裸 positional 一律视为 skuId。
  values.sku = [...(values.sku || []), ...positionals.filter((p) => !p.startsWith('-'))];
  return values;
}

function loadEnvIfPresent() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2];
    }
  }
}

async function main() {
  const args = parseCliArgv(process.argv.slice(2));
  if (!args.once) {
    console.error('提示：当前仅支持 --once 模式（常驻调度请用 node server.js）');
    process.exit(2);
  }
  loadEnvIfPresent();

  const skuIds = args.sku || [];
  if (args['dry-run']) {
    const results = [];
    let failed = 0;
    for (const skuId of skuIds) {
      try {
        const product = await fetchProduct(skuId);
        results.push(product);
        console.log(`✓ ${skuId} ${product.title} ¥${product.price} 销量 ${product.sales}`);
      } catch (err) {
        failed++;
        if (err instanceof XhsProductNotFoundError) {
          console.error(`✗ ${skuId} ${err.message}`);
        } else {
          console.error(`✗ ${skuId} 网络错误: ${err.message}`);
        }
      }
    }
    if (args.out && results.length) {
      fs.writeFileSync(args.out, JSON.stringify(results, null, 2));
      console.log(`已写入 ${args.out}`);
    }
    process.exit(failed > 0 ? 1 : 0);
  }

  // 正式模式：lib/collector.js（幂等：同日重跑只更新不重建）
  const { runCollection } = require('../lib/collector.js');
  const { FeishuClient } = require('../lib/feishu.js');
  const { evaluateAfterCollect } = require('../lib/alerts.js');
  const summary = await runCollection({ onlySku: skuIds.length ? skuIds : undefined });
  console.log(
    `采集完成：成功 ${summary.okCount}，失败 ${summary.failedCount}`
  );
  // 采集后评估销量提醒（未开启则空跑；提醒失败不影响采集退出码）
  try {
    const alerts = await evaluateAfterCollect({ feishu: new FeishuClient() });
    if (alerts.sent.length) {
      console.log(`销量提醒：已发送 ${alerts.sent.length} 条`);
    }
    for (const f of alerts.failed) {
      console.error(`  ✗ 提醒未送达 ${f.skuId}: ${f.error}`);
    }
  } catch (err) {
    console.error(`提醒评估失败：${err.message}`);
  }
  if (summary.errors.length) {
    for (const e of summary.errors) console.error(`  ✗ ${e.skuId}: ${e.reason}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
