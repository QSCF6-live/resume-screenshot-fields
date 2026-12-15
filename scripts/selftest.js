#!/usr/bin/env node
/**
 * 自检：不依赖任何私有数据，用仓库内合成简历跑通图片与PDF两条路径。
 * 用法: node scripts/selftest.js
 * 成功输出 SELFTEST OK；失败退出码1。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'extract_fields.js');
const FIXTURES = path.join(ROOT, 'fixtures');

function parseCsv(text) {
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
  return rows;
}

function run(args, outDir) {
  execFileSync(process.execPath, [CLI, ...args, '--out', outDir], {
    cwd: ROOT,
    stdio: 'pipe',
    timeout: 180000,
  });
  return parseCsv(fs.readFileSync(path.join(outDir, 'fields.csv'), 'utf8'));
}

function assert(cond, msg, failures) {
  if (cond) console.log(`  ok  ${msg}`);
  else { console.log(`  FAIL ${msg}`); failures.push(msg); }
}

const failures = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-selftest-'));

if (process.platform === 'darwin' && !fs.existsSync(path.join(ROOT, 'assets', 'ocr-core', 'bin', 'vision_ocr'))) {
  failures.push('Vision引擎缺失：先运行 bash scripts/build_native.sh');
  console.log('  FAIL Vision引擎缺失：先运行 bash scripts/build_native.sh');
}

try {
  console.log('1. 通用版式（图片）');
  const imgRows = run(['--files', path.join(FIXTURES, 'generic-resume.png'), '--profile', 'generic-resume'], path.join(tmp, 'img'));
  const r = imgRows[0] || {};
  const expect = {
    age: '30', education: '本科', workYears: '5年',
    position: '产品经理', salary: '20-25K', firstJob: '2021.03-2024.05',
  };
  for (const [k, v] of Object.entries(expect)) assert(r[k] === v, `${k}=${v}（实际 ${r[k] || '空'}）`, failures);
  assert(r.needsManual === '0', 'needsManual=0', failures);

  console.log('2. 未知版式（非简历）');
  const badRows = run(['--files', path.join(FIXTURES, 'not-resume.png'), '--profile', 'auto'], path.join(tmp, 'bad'));
  assert(badRows[0]?.needsManual === '1', 'needsManual=1', failures);
  assert(!badRows[0]?.position, '不硬猜职位', failures);

  console.log('3. PDF 路径');
  if (fs.existsSync('/usr/bin/sips') && fs.existsSync(path.join(ROOT, 'assets', 'ocr-core', 'bin', 'pdf_render'))) {
    const pdf = path.join(tmp, 'fixture.pdf');
    execFileSync('sips', ['-s', 'format', 'pdf', path.join(FIXTURES, 'generic-resume.png'), '--out', pdf], { stdio: 'pipe' });
    const pdfRows = run(['--files', pdf, '--profile', 'generic-resume'], path.join(tmp, 'pdf'));
    const p = pdfRows[0] || {};
    for (const k of Object.keys(expect)) assert(p[k] === expect[k], `PDF ${k}=${expect[k]}（实际 ${p[k] || '空'}）`, failures);
  } else {
    console.log('  skip 无sips或pdf_render，跳过PDF自检');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\nSELFTEST FAILED (${failures.length})`);
  process.exit(1);
}
console.log('\nSELFTEST OK');