/**
 * 通用流水线：图片 → OCR 行 → 六字段。
 *
 * 与具体招聘平台解耦：
 *   - 引擎层只管识别（engines.js）
 *   - 字段层只管几何与文字（fields.js）
 *   - 版式画像只描述"标题叫什么"（profiles/*.json）
 *
 * 不调用任何云端；本地两段都失败时返回 needsManual=true，由上层决定是否人工/模型兜底。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { runVision, runPpocr, visionAvailable, ppocrAvailable } = require('./engines');
const { extractCandidateFields, workYearsToString, salaryToString, periodToString } = require('./fields');

const PROFILES_DIR = path.resolve(__dirname, '..', '..', 'profiles');
const PDF_RENDER = path.join(__dirname, 'bin', 'pdf_render');

function loadProfile(spec) {
  if (!spec || spec === 'auto') return null;
  if (typeof spec === 'object') return spec;
  const file = spec.endsWith('.json') || spec.includes(path.sep) ? spec : path.join(PROFILES_DIR, `${spec}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function pageToText(page) {
  return [...page.lines]
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
    .map((l) => l.text.trim())
    .filter(Boolean)
    .join('\n');
}

function hardMissing(f) {
  return !f.age || !f.education || !f.workYears || !f.firstJob;
}

function filledCount(f) {
  return [f.age, f.education, f.workYears, f.expectedPosition, f.expectedSalary, f.firstJob]
    .filter((v) => v !== null && v !== undefined && v !== '').length;
}

/** 期望块里有薪资痕迹却没解析出来（典型：“8-15K”被读成“0-15K”） */
function hasSalaryTrace(page) {
  const head = [...page.lines].sort((a, b) => a.y - b.y).slice(0, 14);
  return head.some((l) => /\d+\s*[-~—]\s*\d+\s*[Kk万]|[Kk]\s*[-~—]|面议/.test(l.text));
}

function mergeFields(a, b) {
  const pick = (x, y) => (x === null || x === undefined || x === '' ? y : x);
  const merged = {
    age: pick(a.age, b.age),
    education: pick(a.education, b.education),
    workYears: pick(a.workYears, b.workYears),
    expectedPosition: pick(a.expectedPosition, b.expectedPosition),
    expectedSalary: pick(a.expectedSalary, b.expectedSalary),
    firstJob: pick(a.firstJob, b.firstJob),
    issues: [...a.issues, ...b.issues],
    repairs: [...new Set([...a.repairs, ...b.repairs])],
    needsCloud: false,
  };
  merged.needsCloud = hardMissing(merged);

  const solved = {
    AGE_MISSING: 'age',
    EDU_MISSING: 'education',
    EDU_UNKNOWN: 'education',
    YEARS_MISSING: 'workYears',
    YEARS_REPAIRED: 'workYears',
    YEARS_OUT_OF_RANGE: 'workYears',
    YEARS_AGE_CONFLICT: 'workYears',
    POSITION_MISSING: 'expectedPosition',
    SALARY_MISSING: 'expectedSalary',
    SALARY_INVERTED: 'expectedSalary',
    FIRST_JOB_MISSING: 'firstJob',
  };
  merged.issues = merged.issues.filter((i) => {
    const f = solved[i.code];
    return !f || !merged[f];
  });
  return merged;
}

function extract(page, profile) {
  return extractCandidateFields(page, profile ? { profile } : {});
}

/**
 * 识别一张图片。
 * @param {string} imagePath
 * @param {{profile?: string|object}} opts
 * @returns {Promise<{text,fields,engine,ms,needsManual,noEngine?}>}
 */
async function ocrImage(imagePath, opts = {}) {
  const t0 = Date.now();
  const profile = loadProfile(opts.profile || 'auto');
  let page = null;
  let engine = 'none';
  let visionMs = 0;
  let ppMs = 0;

  const vision = await runVision(imagePath).catch(() => null);
  if (vision) {
    page = vision;
    engine = 'macos-vision';
    visionMs = vision.ms;
  } else {
    const pp = await runPpocr(imagePath).catch(() => null);
    if (pp) {
      page = pp;
      engine = 'ppocr';
      ppMs = pp.ms;
    }
  }

  if (!page) {
    return {
      text: '',
      fields: extractCandidateFields({ engine: 'cloud', lines: [] }),
      engine: 'none',
      ms: { total: Date.now() - t0 },
      needsManual: true,
      noEngine: !(visionAvailable() || (await ppocrAvailable())),
    };
  }

  let fields = extract(page, profile);

  // auto：BOSS 版式抽不全时，用通用版式再抽一遍（同一份行，不重复识别）
  if (!profile) {
    const generic = loadProfile('generic-resume');
    const alt = extract(page, generic);
    if (filledCount(alt) > filledCount(fields)) fields = alt;
  }

  // 第二段：结构缺口 → PP-OCR 复核补位
  if (engine === 'macos-vision') {
    const needSecond = hardMissing(fields) || !fields.expectedPosition
      || (!fields.expectedSalary && hasSalaryTrace(page));
    if (needSecond) {
      const pp = await runPpocr(imagePath).catch(() => null);
      if (pp) {
        ppMs = pp.ms;
        const f2 = extract(pp, profile);
        fields = mergeFields(fields, f2);
        if (!profile) {
          const alt = mergeFields(extract(pp, loadProfile('generic-resume')), f2);
          if (filledCount(alt) > filledCount(fields)) fields = alt;
        }
        if (!pageToText(page) || pageToText(page).length < 80) page = pp;
        engine = 'vision+ppocr';
      }
    }
  }

  return {
    text: pageToText(page),
    fields,
    engine,
    ms: { vision: visionMs || undefined, ppocr: ppMs || undefined, total: Date.now() - t0 },
    needsManual: hardMissing(fields),
  };
}

/**
 * 把 PDF 渲染成 PNG。返回页图路径数组。
 * 依赖 assets/ocr-core/bin/pdf_render（scripts/build_native.sh 编译）。
 */
function renderPdfPages(pdfPath, opts = {}) {
  if (!fs.existsSync(PDF_RENDER)) {
    throw new Error(`缺少PDF渲染组件，请先运行 scripts/build_native.sh（找不到 ${PDF_RENDER}）`);
  }
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-pdf-'));
  const dpi = String(opts.dpi || 120);
  const maxPages = String(opts.maxPages || 5);
  execFileSync(PDF_RENDER, [pdfPath, outDir, dpi, maxPages], { stdio: 'pipe' });
  const pages = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort()
    .map((f) => path.join(outDir, f));
  if (!pages.length) throw new Error(`PDF没有可渲染页面: ${pdfPath}`);
  return pages;
}

/** 识别一份 PDF：渲染后取信息量足够的第一页（通常就是第1页）。 */
async function ocrPdf(pdfPath, opts = {}) {
  const t0 = Date.now();
  const pages = renderPdfPages(pdfPath, opts);
  let best = null;
  for (const img of pages) {
    const r = await ocrImage(img, opts);
    if (!best || r.text.length > best.text.length) best = r;
    if (r.text.length >= 120) break;
  }
  for (const img of pages) {
    try { fs.unlinkSync(img); } catch (_) {}
    try { fs.rmdirSync(path.dirname(img)); } catch (_) {}
  }
  return {
    ...best,
    ms: { ...(best.ms || {}), total: Date.now() - t0 },
    pages: pages.length,
  };
}

/** 已有 OCR 行（jsonl）直接抽字段，跳过识别 */
function fieldsFromLines(lines, opts = {}) {
  const page = { engine: opts.engine || 'external', lines };
  const profile = loadProfile(opts.profile || 'auto');
  let fields = extract(page, profile);
  if (!profile) {
    const alt = extract(page, loadProfile('generic-resume'));
    if (filledCount(alt) > filledCount(fields)) fields = alt;
  }
  return { text: pageToText(page), fields };
}

function toRecordFields(f) {
  return {
    age: f.age,
    education: f.education,
    workYears: f.workYears ? workYearsToString(f.workYears) : null,
    expectedPosition: f.expectedPosition,
    expectedSalary: f.expectedSalary ? salaryToString(f.expectedSalary) : null,
    firstJob: f.firstJob ? periodToString(f.firstJob) : null,
  };
}

module.exports = {
  toRecordFields,
  ocrImage, ocrPdf, renderPdfPages, fieldsFromLines, loadProfile, pageToText,
  hardMissing, mergeFields, filledCount,
  engines: { visionAvailable, ppocrAvailable },
};