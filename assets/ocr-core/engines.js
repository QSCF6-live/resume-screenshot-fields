/**
 * OCR 引擎层（无第三方依赖）
 *
 * macOS Vision：assets/ocr-core/bin/vision_ocr（随技能内置，universal 二进制）
 * PP-OCR：python + rapidocr_onnxruntime（可选，缺了只影响疑难页）
 *
 * 每个引擎都返回 { lines:[{text,x,y,w,h}], ms }，坐标单位各自保留：
 * Vision 是 0–1 归一化，PP-OCR 是像素；字段层会统一换算。
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const CORE = __dirname;
const VISION_BIN = path.join(CORE, 'bin', 'vision_ocr');
const PP_SCRIPT = path.join(CORE, 'ppocr.py');

function execFileAsync(bin, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); return; }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function visionAvailable() {
  if (process.platform !== 'darwin') return false;
  try { fs.accessSync(VISION_BIN, fs.constants.X_OK); return true; } catch { return false; }
}

async function runVision(imagePath) {
  if (!visionAvailable()) return null;
  const { stdout } = await execFileAsync(VISION_BIN, [imagePath], 90000);
  const data = JSON.parse(stdout);
  const lines = (data.lines || [])
    .map((l) => ({ text: String(l.t || ''), x: l.x, y: l.y, w: l.w, h: l.h, conf: l.conf }))
    .filter((l) => l.text.trim());
  if (!lines.length) return null;
  return { engine: 'macos-vision', lines, ms: Number(data.ms) || 0 };
}

let ppPython;

async function detectPpPython() {
  if (ppPython !== undefined) return ppPython;
  if (process.env.OCR_PPOCR === '0') { ppPython = null; return null; }
  const cands = [
    process.env.OCR_PPOCR_PYTHON,
    process.env.PPOCR_PYTHON,
    'python3',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ].filter(Boolean);
  for (const py of cands) {
    try {
      await execFileAsync(py, ['-c', 'import rapidocr_onnxruntime'], 15000);
      ppPython = py;
      return py;
    } catch { /* next */ }
  }
  ppPython = null;
  return null;
}

async function ppocrAvailable() {
  return !!(await detectPpPython()) && fs.existsSync(PP_SCRIPT);
}

async function runPpocr(imagePath) {
  const py = await detectPpPython();
  if (!py || !fs.existsSync(PP_SCRIPT)) return null;
  const { stdout } = await execFileAsync(py, [PP_SCRIPT, imagePath], 180000);
  const data = JSON.parse((stdout.trim().split('\n').pop() || '{}'));
  const lines = (data.lines || [])
    .map((l) => ({ text: String(l.t || ''), x: l.x, y: l.y, w: l.w, h: l.h, conf: l.conf }))
    .filter((l) => l.text.trim());
  if (!lines.length) return null;
  return { engine: 'ppocr', lines, ms: Number(data.ms) || 0 };
}

/** 返回 [{id, available}]，供 CLI 打印环境自检 */
async function enginesStatus() {
  return [
    { id: 'macos-vision', available: visionAvailable() },
    { id: 'ppocr', available: await ppocrAvailable() },
  ];
}

module.exports = { runVision, runPpocr, visionAvailable, ppocrAvailable, enginesStatus, VISION_BIN, PP_SCRIPT };