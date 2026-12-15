#!/usr/bin/env node
/**
 * 批量把简历截图/PDF抽成结构化字段（通用版，不依赖筛选程序）。
 *
 * 用法:
 *   node extract_fields.js --dir <目录> [--out <目录>] [--profile auto|boss-panel|generic-resume|liepin-panel|zhilian-panel|<json>]
 *                          [--limit N] [--concurrency 4] [--resume] [--baseline base.csv] [--redact]
 *
 * 输出（默认 <目录>/ocr-out）:
 *   fields.csv      每份一行
 *   pages.jsonl     文件→姓名/文本长度
 *   summary.json    填充率、引擎分布、耗时、失败清单、基线差异
 */

const fs = require('fs');
const path = require('path');
const { ocrImage, ocrPdf, toRecordFields } = require('../assets/ocr-core/pipeline');
const { enginesStatus } = require('../assets/ocr-core/engines');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return def;
}
const flag = (name) => process.argv.includes(`--${name}`);

const dir = arg('dir');
const listArg = arg('files');
if (!dir && !listArg) {
  console.error('用法: node extract_fields.js --dir <目录> [--out <目录>] [--profile auto|boss-panel|generic-resume|liepin-panel|zhilian-panel|xx.json] [--limit N] [--concurrency 4] [--resume] [--baseline x.csv] [--redact]');
  process.exit(1);
}
const outDir = arg('out', dir ? path.join(dir, 'ocr-out') : path.join(process.cwd(), 'ocr-out'));
const limit = parseInt(arg('limit', '0'), 10) || 0;
const concurrency = Math.max(1, parseInt(arg('concurrency', '4'), 10) || 4);
const profile = arg('profile', 'auto');
const resumeMode = flag('resume');
const redact = flag('redact');
const baselinePath = arg('baseline');

function nameFromText(text, fallback) {
  const first = (text || '').split('\n')[0] || '';
  const cleaned = first
    .replace(/(刚刚活跃|今日活跃|本周活跃|\d+日内活跃|月内活跃|在线|·在线|已离职|在职).*$/, '')
    .replace(/[|丨].*$/, '')
    .trim();
  return cleaned && cleaned.length <= 20 ? cleaned : fallback;
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let header = null;
  let cur = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cur.push(cell); cell = ''; }
    else if (ch === '\n') {
      cur.push(cell); cell = '';
      if (!header) header = cur;
      else if (cur.some((x) => x !== '')) rows.push(Object.fromEntries(header.map((h, j) => [h, cur[j] ?? ''])));
      cur = [];
    } else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || cur.length) {
    cur.push(cell);
    if (!header) header = cur;
    else if (cur.some((x) => x !== '')) rows.push(Object.fromEntries(header.map((h, j) => [h, cur[j] ?? ''])));
  }
  return rows;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

(async () => {
  const files = listArg
    ? listArg.split(',').map((x) => x.trim()).filter(Boolean)
    : fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp|pdf)$/i.test(f)).sort().map((f) => path.join(dir, f));
  const selected = limit > 0 ? files.slice(0, limit) : files;

  if (!selected.length) {
    console.error(`没有可处理的图片/PDF: ${dir || listArg}`);
    process.exit(1);
  }

  const status = await enginesStatus();
  console.log(`引擎: ${status.map((s) => `${s.id}=${s.available ? 'ok' : 'missing'}`).join('  ')}`);

  fs.mkdirSync(outDir, { recursive: true });
  const csvPath = path.join(outDir, 'fields.csv');
  let existing = new Map();
  if (resumeMode && !redact && fs.existsSync(csvPath)) {
    for (const r of readCsv(csvPath)) {
      if (r.file && !r.error) existing.set(r.file, r);
    }
    console.log(`续跑：已有 ${existing.size} 份成功结果，跳过`);
  }

  const pages = [];
  const started = Date.now();
  let done = 0;
  let skipped = 0;

  const rows = await mapLimit(selected, concurrency, async (abs, idx) => {
    const base = path.basename(abs);
    if (existing.has(base)) {
      skipped++;
      return existing.get(base);
    }
    const seq = String(idx + 1).padStart(3, '0');
    const isPdf = /\.pdf$/i.test(abs);
    let row;
    try {
      const r = isPdf ? await ocrPdf(abs, { profile }) : await ocrImage(abs, { profile });
      const f = toRecordFields(r.fields);
      const name = redact ? `候选人${idx + 1}` : nameFromText(r.text, path.parse(base).name);
      const fileLabel = redact ? `resume-${seq}${isPdf ? '.pdf' : path.extname(base).toLowerCase()}` : base;
      const filled = [f.age, f.education, f.workYears, f.expectedPosition, f.expectedSalary, f.firstJob]
        .filter((v) => v !== null && v !== undefined && v !== '').length;
      row = {
        name, file: fileLabel,
        age: f.age, education: f.education, workYears: f.workYears,
        position: f.expectedPosition, salary: f.expectedSalary, firstJob: f.firstJob,
        confidence: (filled / 6).toFixed(2),
        engine: r.engine, ms: r.ms.total, needsManual: r.needsManual ? 1 : 0,
        issues: r.fields.issues.map((x) => x.code).join('|'),
      };
      pages.push({ file: fileLabel, name, textLength: r.text.length, pages: r.pages || 1 });
    } catch (e) {
      row = {
        name: redact ? `候选人${idx + 1}` : path.parse(base).name,
        file: redact ? `resume-${seq}${isPdf ? '.pdf' : path.extname(base).toLowerCase()}` : base,
        error: (e.message || 'failed').slice(0, 160),
      };
    }
    done++;
    if (done % 10 === 0 || done + skipped === selected.length) {
      console.log(`${done + skipped}/${selected.length}  ${Math.round((Date.now() - started) / 1000)}s`);
    }
    return row;
  });

  const cols = ['name', 'file', 'age', 'education', 'workYears', 'position', 'salary', 'firstJob', 'confidence', 'engine', 'ms', 'needsManual', 'issues', 'error'];
  fs.writeFileSync(csvPath,
    [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'pages.jsonl'), pages.map((p) => JSON.stringify(p)).join('\n') + '\n', 'utf8');

  const ok = rows.filter((r) => !r.error);
  const filled = (k) => ok.filter((r) => r[k] !== null && r[k] !== undefined && r[k] !== '').length;
  const nums = ok.map((r) => Number(r.ms) || 0).sort((a, b) => a - b);
  const summary = {
    total: rows.length, ok: ok.length, failed: rows.length - ok.length,
    skipped, needsManual: ok.filter((r) => Number(r.needsManual) === 1).length,
    profile, redacted: redact,
    fill: {
      age: filled('age'), education: filled('education'), workYears: filled('workYears'),
      position: filled('position'), salary: filled('salary'), firstJob: filled('firstJob'),
    },
    engines: ok.reduce((m, r) => ((m[r.engine] = (m[r.engine] || 0) + 1), m), {}),
    ms: { median: nums.length ? nums[Math.floor(nums.length / 2)] : 0, p90: nums.length ? nums[Math.floor(nums.length * 0.9)] : 0 },
    elapsedSec: Math.round((Date.now() - started) / 1000),
    failures: rows.filter((r) => r.error).map((r) => ({ file: r.file, error: r.error })),
  };

  if (baselinePath && fs.existsSync(baselinePath)) {
    const base = new Map(readCsv(baselinePath).map((r) => [r.file, r]));
    const map = { age: 'age', education: 'education', workYears: 'workYears', position: 'position', salary: 'salary', firstJob: 'firstJob' };
    const diffs = [];
    for (const r of ok) {
      const b = base.get(r.file);
      if (!b) continue;
      for (const [key, col] of Object.entries(map)) {
        if (String(b[key] ?? '') !== String(r[col] ?? '')) diffs.push({ file: r.file, field: key, baseline: b[key] ?? '', current: r[col] ?? '' });
      }
    }
    fs.writeFileSync(path.join(outDir, 'baseline-diff.csv'),
      ['file,field,baseline,current'].concat(diffs.map((d) => [d.file, d.field, d.baseline, d.current].map(csvCell).join(','))).join('\n') + '\n', 'utf8');
    summary.baselineDiff = diffs.length;
    if (diffs.length) {
      console.log(`基线差异 ${diffs.length} 处：`);
      diffs.slice(0, 10).forEach((d) => console.log(`  ${d.file} ${d.field}: ${d.baseline} → ${d.current}`));
    }
  }

  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(JSON.stringify({ outDir, ...summary }, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });