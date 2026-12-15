"use strict";
/**
 * ocr-fields —— BOSS 候选人页字段抽取层
 *
 * 设计前提（来自121张实测 + 20张字段级基准）：
 * 1. 识别准确率本身够用，出错集中在"竖线被读成1"这类字形污染，所以核心是归一化+白名单，不是换模型。
 * 2. 置信度不能当门禁（Vision 对正确行给0.30，PP 对危险行给0.78），升级云端靠结构校验：字段缺失、解析矛盾。
 * 3. 字段抽取和引擎选择解耦，任何引擎只要给出 lines[{text,x,y,w,h}] 就能跑。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.BOSS_PANEL_PROFILE = void 0;
exports.findHeaderLine = findHeaderLine;
exports.parseHeader = parseHeader;
exports.parseExpectation = parseExpectation;
exports.parseFirstJob = parseFirstJob;
exports.extractCandidateFields = extractCandidateFields;
exports.chooseEngine = chooseEngine;
exports.shouldEscalate = shouldEscalate;
exports.reconcile = reconcile;
exports.workYearsToString = workYearsToString;
exports.salaryToString = salaryToString;
exports.periodToString = periodToString;
exports.BOSS_PANEL_PROFILE = {
    id: 'boss-panel',
    expectationLabels: ['期望职位', '最近关注'],
    sections: ['工作经历', '教育经历', '项目经历', '项目经验', '个人优势', '工作职责', '求职意向', '基本信息', '查看全部'],
};
function resolveProfile(p) {
    return {
        expectationLabels: p?.expectationLabels?.length ? p.expectationLabels : exports.BOSS_PANEL_PROFILE.expectationLabels,
        sections: p?.sections?.length ? p.sections : exports.BOSS_PANEL_PROFILE.sections,
    };
}
/* ------------------------------------------------------------------ */
/* 基础清洗                                                            */
/* ------------------------------------------------------------------ */
const EDU_FIX = [
    [/本料|本枓|本斗/g, '本科'],
    [/硕土|硕土生|项士/g, '硕士'],
    [/博土|傅士/g, '博士'],
    [/大専|大亍|專科|专科/g, '大专'],
    [/碩士|碩土/g, '硕士'],
    [/學士/g, '本科'],
];
const EDUCATION = ['博士', '硕士', '本科', '大专', '高中', '中专', '初中'];
const CITY = new Set([
    '成都', '重庆', '北京', '上海', '深圳', '广州', '杭州', '武汉', '西安', '南京', '苏州', '天津',
    '长沙', '郑州', '青岛', '宁波', '东莞', '佛山', '合肥', '福州', '厦门', '济南', '昆明', '贵阳',
    '南宁', '南昌', '太原', '石家庄', '沈阳', '大连', '长春', '哈尔滨', '兰州', '乌鲁木齐', '海口',
    '珠海', '无锡', '常州', '温州', '嘉兴', '泉州', '惠州', '中山', '汕头',
]);
const INDUSTRY = new Set([
    '互联网', '电子商务', '教育培训', '医疗健康', '制造业', '金融', '金融科技', '房地产', '游戏',
    '人工智能', '企业服务', '消费品', '汽车', '物流', '文娱', '广告营销', '本地生活', '大数据',
    '计算机软件', '通信', '半导体', '新能源', '医院', '学校', '政府', '非营利',
]);
const NOISE = [
    '期望职位', '期望薪资', '期望行业', '期望城市', '求职', '行业不限', '已离职', '在职',
    '随时到岗', '暂不考虑', '面议', '元/月', '不限',
    // 区块标题：窄面板下会落进期望窗口，被当成职位
    '工作经历', '教育经历', '项目经历', '项目经验', '个人优势', '工作职责', '求职意向', '基本信息', '查看全部',
];
/** 姓名行特征：Vision 常把"李梦娇 本周活跃"识别成一行，不能被当成期望职位 */
const NAME_LINE_RE = /(本周|今日|刚刚|日内|月内)\s*活跃|先生|女士|查看全部/;
function toHalfWidth(s) {
    return s
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/Ｋ/g, 'K')
        .replace(/／/g, '/')
        .replace(/～/g, '~');
}
/**
 * 竖线修复：BOSS 用细竖线分隔头部/期望行，PP-OCR 有27%把"|"读成"1"。
 * 只修"夹在两个汉字之间、且后面不是 年/岁"的那种 1，避免把"本科1年"的1也吃掉。
 */
function fixSeparators(s) {
    let digitFixed = false;
    const text = s
        .replace(/｜/g, '|')
        .replace(/丨/g, '|')
        .replace(/(?<=[\u4e00-\u9fa5])\s*[1lI]\s*(?=[A-Za-z])/g, () => {
        digitFixed = true;
        return '|';
    })
        .replace(/(?<=[\u4e00-\u9fa5])\s*[1lI]\s*(?=(?!年|岁)[\u4e00-\u9fa5])/g, () => {
        digitFixed = true;
        return '|';
    });
    return { text, digitFixed };
}
/* ------------------------------------------------------------------ */
/* 头部：年龄 / 学历 / 年限                                             */
/* ------------------------------------------------------------------ */
/**
 * 坐标单位归一化。
 * Vision 的 jsonl 给 0..1 归一化坐标，PP-OCR 给像素。本模块的几何阈值
 * （8px、110px 窗口）按像素调过，归一化坐标直接进来会把"期望职位"的取值
 * 窗口放大到整页，结果把头部学历当成期望职位。
 * 这里把归一化坐标换算成「虚拟页高 3000px」，阈值行为与真实像素一致。
 */
function normalizeUnits(page) {
    const lines = page.lines;
    if (!lines.length)
        return page;
    const maxY = Math.max(...lines.map((l) => l.y + l.h));
    const maxX = Math.max(...lines.map((l) => l.x + l.w));
    if (maxY > 1.5 || maxX > 1.5)
        return page;
    return {
        ...page,
        lines: lines.map((l) => ({ ...l, y: l.y * 3000, h: l.h * 3000, x: l.x * 1000, w: l.w * 1000 })),
    };
}
/** 窄面板折行：年龄与「学历|年限|状态」会被拆成两行 */
const HEADER_TAIL_RE = /本科|硕士|博士|大专|高中|中专|初中|本料|硕土|碩士|專科|专科|年|到岗|在职|离职|应届|考虑机会|暂不考虑/;
function findHeaderLine(page, profile) {
    const p = normalizeUnits(page);
    const prof = resolveProfile(profile);
    const labels = prof.expectationLabels;
    const lines = [...p.lines].sort((a, b) => a.y - b.y);
    const scored = lines.filter((l) => l.text.includes('岁'));
    if (scored.length === 0)
        return null;
    const hasEdu = (t) => EDUCATION.some((e) => t.includes(e)) || /本料|硕土|碩士/.test(t);
    // ① 一行里就有年龄+学历
    const whole = scored.find((l) => hasEdu(l.text));
    if (whole)
        return stripScale(whole, page);
    // ② 同一行被拆成多个文本框（列式简历常见）：按 y 合并整行再解析
    {
        const anchor = scored[0];
        const tol = Math.max(anchor.h * 0.8, 6);
        const row = lines
            .filter((l) => Math.abs(l.y - anchor.y) <= tol)
            .filter((l) => !labels.some((x) => l.text.includes(x)))
            .sort((a, b) => a.x - b.x);
        const rowText = row.map((l) => l.text.trim()).filter(Boolean).join(' | ');
        if (row.length > 1 && hasEdu(rowText)) {
            return stripScale({ ...anchor, text: rowText, h: Math.max(...row.map((l) => l.h)) }, page);
        }
    }
    // ③ 折行：把「只有年龄」那行和紧邻的一行拼起来
    for (const anchor of scored) {
        const idx = lines.indexOf(anchor);
        for (const cand of [lines[idx + 1], lines[idx - 1]]) {
            if (!cand)
                continue;
            if (labels.some((x) => cand.text.includes(x)) || prof.sections.some((x) => cand.text.includes(x)))
                continue;
            if (Math.abs(cand.y - anchor.y) > 90)
                continue;
            if (!HEADER_TAIL_RE.test(cand.text))
                continue;
            if (!hasEdu(cand.text) && !/\d+\s*年/.test(cand.text))
                continue;
            const merged = {
                ...anchor,
                text: `${anchor.text} | ${cand.text}`,
                y: Math.min(anchor.y, cand.y),
                h: Math.max(anchor.h, cand.h),
            };
            return stripScale(merged, page);
        }
    }
    return stripScale(scored[0], page);
}
/** 归一化时坐标放大过，返回前折算回原比例 */
function stripScale(line, original) {
    const maxY = Math.max(...original.lines.map((l) => l.y + l.h));
    if (maxY > 1.5)
        return line;
    return { ...line, y: line.y / 3000, h: line.h / 3000, x: line.x / 1000, w: line.w / 1000 };
}
/** 年限修复：BOSS 只有 1..10年 或 10年以上，凡超出则按"竖线被读成1"回退 */
function repairWorkYears(raw, atLeast) {
    const inRange = (v) => v >= 1 && v <= 10;
    if (inRange(raw))
        return { value: raw, atLeast, repaired: false };
    // 竖线粘在数字前：110年/110年以上 -> 10年/10年以上
    if (raw >= 100 && inRange(raw - 100)) {
        return { value: raw - 100, atLeast, repaired: true };
    }
    if (atLeast) {
        // 20年以上 -> 10年以上
        const cand = raw - 10;
        if (inRange(cand))
            return { value: cand, atLeast, repaired: true };
        return null;
    }
    // 18年 -> 8年，17年 -> 7年
    const mod = raw % 10;
    if (inRange(mod))
        return { value: mod, atLeast, repaired: true };
    return null;
}
function parseHeader(line, fd, opts = {}) {
    const repair = opts.repair !== false;
    let text = toHalfWidth(line.text);
    if (repair) {
        const fixed = fixSeparators(text);
        text = fixed.text;
        if (fixed.digitFixed)
            fd.repairs.push('竖线数字还原');
        for (const [re, to] of EDU_FIX) {
            if (re.test(text)) {
                text = text.replace(re, to);
                fd.repairs.push(`学历字形修正:${to}`);
                re.lastIndex = 0;
            }
        }
    }
    const ageM = text.match(/(\d{1,2})\s*岁/);
    let age = null;
    if (ageM) {
        const n = Number(ageM[1]);
        if (n >= 16 && n <= 70)
            age = n;
        else
            fd.issues.push({ code: 'AGE_MISSING', detail: `年龄越界:${n}` });
    }
    else {
        fd.issues.push({ code: 'AGE_MISSING', detail: `头部未识别出年龄:${line.text}` });
    }
    let education = null;
    for (const e of EDUCATION) {
        if (text.includes(e)) {
            education = e;
            break;
        }
    }
    if (!education) {
        fd.issues.push({ code: 'EDU_UNKNOWN', detail: `学历不在白名单:${line.text}` });
    }
    let workYears = null;
    const tail = education ? text.slice(text.indexOf(education) + education.length) : text;
    if (/应届毕业生|应届生/.test(tail)) {
        workYears = { kind: 'fresh' };
    }
    else if (/(\d{2}|\d{4})\s*年\s*毕业/.test(tail)) {
        // BOSS 对应届生显示毕业年份："22岁|大专|24年毕业|离校-随时到岗"
        workYears = { kind: 'fresh' };
        fd.repairs.push('毕业年计入应届');
    }
    else {
        const yM = tail.match(/(\d{1,3})\s*年\s*(以上)?/);
        if (yM) {
            const raw = Number(yM[1]);
            const atLeast = Boolean(yM[2]);
            if (repair) {
                const fixed = repairWorkYears(raw, atLeast);
                if (!fixed) {
                    fd.issues.push({ code: 'YEARS_OUT_OF_RANGE', detail: `年限无法归一:${raw}${atLeast ? '以上' : ''}` });
                }
                else {
                    if (fixed.repaired)
                        fd.repairs.push(`年限修复:${raw}${atLeast ? '以上' : ''}→${fixed.value}${fixed.atLeast ? '以上' : ''}`);
                    workYears = { kind: 'years', value: fixed.value, atLeast: fixed.atLeast };
                }
            }
            else {
                workYears = { kind: 'years', value: raw, atLeast };
            }
        }
        else {
            fd.issues.push({ code: 'YEARS_MISSING', detail: `头部未识别出年限:${line.text}` });
        }
    }
    if (age !== null && workYears && workYears.kind === 'years' && workYears.value > age - 14) {
        fd.issues.push({
            code: 'YEARS_AGE_CONFLICT',
            detail: `年限${workYears.value}年与年龄${age}岁矛盾`,
        });
    }
    return { age, education, workYears };
}
/* ------------------------------------------------------------------ */
/* 期望职位 / 期望薪资                                                 */
/* ------------------------------------------------------------------ */
const SEP_RE = /[|丨｜]/;
function expectationWindow(page, profile) {
    const lines = [...normalizeUnits(page).lines].sort((a, b) => a.y - b.y);
    const prof = resolveProfile(profile);
    // 版式差异：多数面板写「期望职位」，部分牛人写「最近关注」，
    // 两者都是「城市 | 职位 | 行业 | 薪资」四段，取值规则一致。
    const label = lines.find((l) => {
        const t = l.text.trim();
        return prof.expectationLabels.some((x) => t === x || t.startsWith(x) || (x === '期望职位' && /期望.{0,2}职位/.test(t)));
    });
    if (!label)
        return null;
    const heights = lines.map((l) => l.h).filter((h) => h > 0).sort((a, b) => a - b);
    const medianH = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 14;
    const span = Math.max(110, medianH * 5);
    // 窗口不能越过下一个区块标题：否则「工作经历」第一条的职位（如“用户运营”）
    // 会被当成期望职位，这是101份实测里真实出现过的一例。
    const SECTION_RE = new RegExp(`^(${prof.sections.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
    const win = [];
    for (const l of lines) {
        if (l === label)
            continue;
        if (l.y < label.y - 8)
            continue;
        if (l.y > label.y + span)
            break;
        if (SECTION_RE.test(l.text.trim()))
            break;
        win.push(l);
    }
    win.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    return { label, window: win };
}
/**
 * 职位与行业列表粘连时切掉行业部分。
 * 典型：PP 把「SEO丨计算机软件、智能硬件/消费电子」读成「SEOI计算机软件…」，
 * 整段带「、」会被丢弃，最后错拿工作经历里的职位。切到行业词为止，
 * 再把残留的分隔符字形（1/l/I/丨）去掉；切不出至少2个字就原样返回。
 */
function stripIndustryTail(tok) {
    const words = [...INDUSTRY].sort((a, b) => b.length - a.length);
    for (const w of words) {
        const i = tok.indexOf(w);
        if (i < 2)
            continue;
        const head = tok.slice(0, i).replace(/[\s|丨1lI·、，,/]+$/, '');
        if (head.length >= 2)
            return head;
    }
    return tok;
}
function cleanToken(tok) {
    let t = toHalfWidth(tok).replace(/^[\s·•:：\-]+|[\s·•:：\-]+$/g, '').trim();
    // “网站编辑 行业不限”这类尾巴不属于职位名
    t = t.replace(/[\s·]*行业(不限)?$/, '').trim();
    // 间隔点字形不一：· • ・ ‧ ∙ ：都可能来自同一个"·"
    t = t.replace(/[•・‧∙：:]/g, '·').replace(/·{2,}/g, '·').replace(/^·|·$/g, '');
    for (const city of CITY) {
        if (t.startsWith(city) && t.length > city.length + 1) {
            t = t.slice(city.length).replace(/^[\s·•:：\-|]+/, '');
            break;
        }
    }
    return t;
}
function parseExpectation(page, fd, profile) {
    const ctx = expectationWindow(page, profile);
    if (!ctx) {
        fd.issues.push({ code: 'POSITION_MISSING', detail: '页面未找到期望职位区块' });
        return { expectedPosition: null, expectedSalary: null };
    }
    // 有的引擎把标签和值放在同一行，有的分成两行；标签叫法由 profile 决定。
    const prof = resolveProfile(profile);
    let labelRest = toHalfWidth(ctx.label.text).trim();
    const hit = prof.expectationLabels
        .slice()
        .sort((a, b) => b.length - a.length)
        .find((x) => labelRest.startsWith(x));
    if (hit)
        labelRest = labelRest.slice(hit.length);
    labelRest = labelRest.replace(/^\s*[:：|丨·\-]+\s*/, '');
    const combined = [labelRest, ...ctx.window.map((l) => l.text)].join(' | ');
    const normalized = fixSeparators(toHalfWidth(combined)).text;
    let expectedSalary = null;
    const r1 = normalized.match(/(\d{1,3})\s*[-–—~至]\s*(\d{1,3})\s*[Kk千]/);
    const r2 = normalized.match(/(\d{1,3})\s*[Kk]\s*[-–—~至]\s*(\d{1,3})\s*[Kk]/);
    const sm = r1 ?? r2;
    if (sm) {
        let min = Number(sm[1]);
        let max = Number(sm[2]);
        if (min > max) {
            // 竖线被读成1粘在区间起点：115-20K → 15-20K，18-10K → 8-10K
            const raw = String(sm[1]);
            for (let cut = 1; cut < raw.length; cut++) {
                const cand = Number(raw.slice(cut));
                if (cand >= 1 && cand < max) {
                    fd.repairs.push(`薪资修复:${sm[1]}-${sm[2]}K→${cand}-${max}K`);
                    min = cand;
                    break;
                }
            }
        }
        if (min === 0) {
            // “8-15K”被读成“0-15K”：下限为 0 不是有效区间，宁可升级云端也不猜
            fd.issues.push({ code: 'SALARY_MISSING', detail: `薪资下限为零:${sm[0]}` });
        }
        else if (min < max)
            expectedSalary = { kind: 'range', min, max };
        else
            fd.issues.push({ code: 'SALARY_INVERTED', detail: `薪资区间异常:${sm[0]}` });
    }
    else if (/面议/.test(normalized)) {
        expectedSalary = { kind: 'negotiable' };
    }
    else {
        fd.issues.push({ code: 'SALARY_MISSING', detail: '期望薪资未识别' });
    }
    let expectedPosition = null;
    const tokens = [];
    for (const raw of [labelRest, ...ctx.window.map((l) => l.text)]) {
        for (const p of fixSeparators(toHalfWidth(raw)).text.split(SEP_RE))
            tokens.push(p);
    }
    for (const rawTok of tokens) {
        const t = cleanToken(stripIndustryTail(rawTok));
        if (!t)
            continue;
        if (NOISE.some((n) => t === n || t.includes('期望')))
            continue;
        if (NAME_LINE_RE.test(t))
            continue;
        if (t.includes('、'))
            continue; // 行业列表混进来了
        if (CITY.has(t) || INDUSTRY.has(t))
            continue;
        if (/^\d/.test(t) || /[Kk]/.test(t) || /\d+\s*[-–—~]\s*\d+/.test(t))
            continue;
        if (t.length < 2 || t.length > 24)
            continue;
        if (!/[A-Za-z\u4e00-\u9fa5]/.test(t))
            continue;
        expectedPosition = t;
        break;
    }
    if (!expectedPosition) {
        fd.issues.push({ code: 'POSITION_MISSING', detail: '期望职位值为空' });
    }
    return { expectedPosition, expectedSalary };
}
/* ------------------------------------------------------------------ */
/* 首个工作起止                                                        */
/* ------------------------------------------------------------------ */
const YEAR = '(20\\d{2}|19\\d{2})';
const DATE = `${YEAR}\\s*[.\\-/年]\\s*(\\d{1,2})`;
const WORK_SECTION_RE = /^(工作经历|工作经验|职业经历|工作背景)/;
/** OCR 常把标题前的竖线/方括号一起读进来，比较前先剥掉 */
function cleanSectionTitle(text) {
    return text.trim().replace(/^[\s|丨·•\[\]【】]+/, '');
}
function isStopSection(text, profile) {
    const t = cleanSectionTitle(text);
    const prof = resolveProfile(profile);
    // 「工作职责」是工作经历内部的小标题，不能当作区块结束
    return prof.sections.some((x) => !x.startsWith('工作') && t.startsWith(x));
}
function periodFromLine(line, re) {
    const text = toHalfWidth(line.text).replace(/\s+/g, '');
    const m = text.match(re);
    if (!m)
        return null;
    const from = `${m[1]}.${m[2].padStart(2, '0')}`;
    let to = null;
    if (!/至今|现在/.test(m[3])) {
        const endM = m[3].match(/(20\d{2}|19\d{2})[.\-/年](\d{1,2})/);
        if (endM)
            to = `${endM[1]}.${endM[2].padStart(2, '0')}`;
    }
    const fromNum = Number(m[1]) * 12 + Number(m[2]);
    if (to) {
        const toNum = Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7));
        if (toNum < fromNum)
            return null; // 顺序反了
    }
    return { from, to };
}
function parseFirstJob(page, header, profile) {
    const lines = [...normalizeUnits(page).lines].sort((a, b) => a.y - b.y);
    const re = new RegExp(`${DATE}\\s*[-–—~至]\\s*((?:20\\d{2}|19\\d{2})\\s*[.\\-/年]\\s*\\d{1,2}|至今|现在)`);
    // 从「工作经历/工作经验」标题往下找，避开教育经历里的时间
    const workHeader = lines.find((l) => WORK_SECTION_RE.test(cleanSectionTitle(l.text)));
    if (workHeader) {
        // 「工作经历」和第一条起止时间常被拆成同一行的两个文本框
        const rowTol = Math.max(workHeader.h * 0.8, 6);
        for (const line of lines) {
            if (line === workHeader || Math.abs(line.y - workHeader.y) > rowTol)
                continue;
            const p = periodFromLine(line, re);
            if (p)
                return p;
        }
        const hi = lines.indexOf(workHeader);
        for (let i = hi + 1; i < lines.length; i++) {
            const line = lines[i];
            if (header && line === header)
                continue;
            if (isStopSection(line.text, profile))
                break;
            const p = periodFromLine(line, re);
            if (p)
                return p;
        }
        return null;
    }
    for (const line of lines) {
        if (header && line === header)
            continue;
        const p = periodFromLine(line, re);
        if (p)
            return p;
    }
    return null;
}
/* ------------------------------------------------------------------ */
/* 对外主入口                                                          */
/* ------------------------------------------------------------------ */
function extractCandidateFields(page, opts = {}) {
    const issues = [];
    const repairs = [];
    const fd = { issues, repairs };
    const totalChars = page.lines.reduce((n, l) => n + l.text.length, 0);
    if (totalChars < 60) {
        issues.push({ code: 'THIN_TEXT', detail: `正文过短:${totalChars}字` });
    }
    const header = findHeaderLine(page, opts.profile);
    let age = null;
    let education = null;
    let workYears = null;
    if (header) {
        const h = parseHeader(header, fd, opts);
        age = h.age;
        education = h.education;
        workYears = h.workYears;
    }
    else {
        issues.push({ code: 'NO_HEADER', detail: '未找到含年龄的头部行' });
    }
    const exp = parseExpectation(page, fd, opts.profile);
    const firstJob = parseFirstJob(page, header, opts.profile);
    if (!firstJob)
        issues.push({ code: 'FIRST_JOB_MISSING', detail: '未识别到工作起止' });
    const partial = {
        age,
        education,
        workYears,
        expectedPosition: exp.expectedPosition,
        expectedSalary: exp.expectedSalary,
        firstJob,
        issues,
        repairs,
        needsCloud: false,
    };
    partial.needsCloud = shouldEscalate(page, partial).escalate;
    return partial;
}
/**
 * 路由原则（本机优先，云端只兜底）：
 * - PDF 有文本层：直接读，不过 OCR。
 * - UI 截图：按平台用系统 OCR（实测 Vision 571ms / PP 2375ms，快4倍且更准）。
 * - 扫描件：本机 OCR 先跑，字段不全再升云端。
 * - 照片/手写/低质：直接云端，本机模型在这类输入上没有把握。
 */
function chooseEngine(input) {
    const available = input.available ?? [];
    if (input.source === 'text-pdf' && input.hasTextLayer !== false) {
        return { engine: 'pdf-text-layer', reason: 'PDF 有文本层，无需 OCR' };
    }
    if (input.source === 'photo') {
        return { engine: 'cloud', reason: '照片/手写类输入，本机模型不可靠' };
    }
    if (input.platform === 'darwin' && !available.includes('ppocr')) {
        return { engine: 'macos-vision', fallback: 'cloud', reason: 'macOS 系统 OCR：实测最快且准确率最高' };
    }
    if (input.platform === 'win32') {
        return { engine: 'windows-ocr', fallback: 'ppocr', reason: 'Windows 系统 OCR 免下载，PP 作跨平台兜底' };
    }
    if (available.includes('ppocr')) {
        return { engine: 'ppocr', fallback: 'cloud', reason: '无系统 OCR 可用，走 PP-OCR ONNX' };
    }
    return { engine: 'cloud', reason: '本机无可用引擎' };
}
/**
 * 用结构校验代替置信度阈值：字段缺失、自相矛盾才升级云端。
 * 只把"初筛真正要用"的字段当硬门槛（年龄/学历/年限/首个起止），
 * 期望职位、期望薪资缺失只记 issue，不触发升级——这两项不影响初筛判断。
 */
function shouldEscalate(page, f) {
    const reasons = [];
    const has = (c) => f.issues.some((i) => i.code === c);
    if (page.lines.reduce((n, l) => n + l.text.length, 0) < 60)
        reasons.push('正文过短，疑似识别失败');
    if (has('NO_HEADER'))
        reasons.push('头部行缺失');
    if (f.age === null)
        reasons.push('年龄缺失');
    if (f.education === null)
        reasons.push('学历不在白名单');
    if (f.workYears === null)
        reasons.push('年限缺失');
    if (has('YEARS_AGE_CONFLICT'))
        reasons.push('年限与年龄矛盾');
    if (f.firstJob === null)
        reasons.push('工作起止缺失');
    return { escalate: reasons.length > 0, reasons };
}
/** 本机与云端结果合并：本机补空，冲突时以云端为准并留痕 */
function reconcile(local, cloud) {
    const merged = {
        ...local,
        age: local.age ?? cloud.age,
        education: local.education ?? cloud.education,
        workYears: local.workYears ?? cloud.workYears,
        expectedPosition: local.expectedPosition ?? cloud.expectedPosition,
        expectedSalary: local.expectedSalary ?? cloud.expectedSalary,
        firstJob: local.firstJob ?? cloud.firstJob,
        issues: [...local.issues],
        repairs: [...new Set([...local.repairs, ...cloud.repairs])],
        needsCloud: false,
    };
    if (local.age !== null && cloud.age !== null && local.age !== cloud.age) {
        merged.age = cloud.age;
        merged.issues.push({ code: 'AGE_MISSING', detail: `本机${local.age}岁与云端${cloud.age}岁不一致，取云端` });
    }
    if (local.workYears && cloud.workYears &&
        local.workYears.kind === 'years' && cloud.workYears.kind === 'years' &&
        local.workYears.value !== cloud.workYears.value) {
        merged.workYears = cloud.workYears;
        merged.issues.push({ code: 'YEARS_OUT_OF_RANGE', detail: '本机与云端年限不一致，取云端' });
    }
    return merged;
}
/* ------------------------------------------------------------------ */
/* 便于落库/展示的序列化                                               */
/* ------------------------------------------------------------------ */
function workYearsToString(w) {
    if (!w)
        return '';
    if (w.kind === 'fresh')
        return '应届生';
    return `${w.value}年${w.atLeast ? '以上' : ''}`;
}
function salaryToString(s) {
    if (!s)
        return '';
    if (s.kind === 'negotiable')
        return '面议';
    return `${s.min}-${s.max}K`;
}
function periodToString(p) {
    if (!p)
        return '';
    return `${p.from}-${p.to ?? '至今'}`;
}
//# sourceMappingURL=fields.js.map