# resume-screenshot-fields

把简历截图或 PDF 批量转成六字段表：**年龄、学历、工作年限、期望职位、期望薪资、第一段工作经历起止**。

纯本地 OCR，不上传图片、不调云端模型。为 macOS 设计，用系统 Vision 做正文识别，PP-OCR 可选做补位。

> Local OCR for Chinese resume screenshots/PDFs on macOS. Extracts six fields into CSV without uploading anything.

> **当前适配范围（2026-12）**
>
> - 已支持：BOSS直聘推荐页/沟通列表的简历面板截图；附件简历（图片或PDF）。
> - 占位适配：`liepin-panel`、`zhilian-panel`按公开网页截图起草，未用当前版本真实样本验证；前程无忧、拉勾等尚未建画像。`generic-resume`为实验性通用版式；未验证版式会标`needsManual=1`。
> - 不支持：一图多份简历、手写简历、非中文简历。

## 为什么做这个

招聘后台的候选人列表只能一张张点开看，复制粘贴到表格既慢又容易错。现有 OCR 工具要么按通用文档识别、字段还要自己写规则，要么把简历传到云端。

这个工具只做一件事：把简历顶部那块信息读成一行结构化数据。适合批量初筛、建档、做人才库，不适合替代人工复核。

## 能抽什么

| 字段 | 示例 | 说明 |
|---|---|---|
| 年龄 | `32` | 16–70 岁 |
| 学历 | `本科` | 大专/本科/硕士/博士/中专/高中等 |
| 工作年限 | `9年` | 含`10年以上`、应届 |
| 期望职位 | `SEO` | 不是当前职位 |
| 期望薪资 | `10-12K` | 支持`面议`；兼职未填时为空 |
| 第一段工作经历起止 | `2023.01-2026.11` | 工作经历列表第一条，通常是最近一份；CSV键名沿用`firstJob` |

## 快速开始

环境：macOS 12+、Node.js 18+、Xcode Command Line Tools（首次编译原生组件用）。

```bash
git clone https://github.com/QSCF6-live/resume-screenshot-fields.git
cd resume-screenshot-fields

# 编译Vision识别与PDF渲染（只需一次；换机器或升级macOS后重跑）
bash scripts/build_native.sh

# 自检：合成简历，不需要任何真实数据
node scripts/selftest.js
# 期望输出 SELFTEST OK
```

跑一批截图：

```bash
node scripts/extract_fields.js --dir ./screenshots --out ./out
```

跑 PDF：

```bash
node scripts/extract_fields.js --dir ./pdfs --profile generic-resume
```

常用参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--dir` / `--files` | — | 输入目录，或逗号分隔的文件列表 |
| `--out` | 输入目录下`ocr-out` | 输出目录 |
| `--profile` | `auto` | `auto`/`boss-panel`/`generic-resume`/`liepin-panel`/`zhilian-panel`/自定义JSON；后两个为未验证占位画像 |
| `--limit` | 全部 | 只跑前N份，试跑用 |
| `--concurrency` | `4` | 并发数 |
| `--resume` | 关 | 跳过已成功文件，断点续跑 |
| `--baseline` | — | 与基线CSV逐格比对，输出`baseline-diff.csv` |
| `--redact` | 关 | 姓名替换为`候选人N`，文件名替换为`resume-00N` |

## 输出

`out/fields.csv`：

```csv
name,file,age,education,workYears,position,salary,firstJob,confidence,engine,ms,needsManual,issues,error
张伟,generic-resume.png,30,本科,5年,产品经理,20-25K,2021.03-2024.05,1.00,macos-vision,1298,0,,
```

- `confidence`：六字段填充比例，`1.00`表示六项都有值，不代表值一定对。
- `needsManual`：`1`表示结构缺失（常见于非简历图、版式不认识），建议人工或上层模型兜底。
- `issues`：缺失/异常代码，如`FIRST_JOB_MISSING`、`SALARY_MISSING`。
- `engine`：`macos-vision`、`vision+ppocr`、`ppocr`。

同时输出`pages.jsonl`（文件→姓名、文本长度）和`summary.json`（填充率、引擎分布、耗时、失败清单）。

## 版式适配

版式差异写在`profiles/*.json`，不改代码：

```json
{
  "id": "my-layout",
  "expectationLabels": ["期望职位", "求职意向"],
  "sections": ["工作经历", "教育背景", "项目经历", "个人优势", "查看全部"]
}
```

- `expectationLabels`：期望职位那一行的标题叫法。
- `sections`：正文区块标题，用于截断期望行，防止把工作经历第一条读成期望职位。

新平台先复制`profiles/generic-resume.json`改字段，用`--profile ./my-layout.json`跑。未知版式先跑`auto`，抽不出会标`needsManual=1`，不硬猜。

`liepin-panel`、`zhilian-panel`目前只是按公开截图起草的占位画像，观察记录和待验证清单见`docs/platform-reference.md`；拿到真实样本校准前，不要把这两个平台当作已支持。

## 实测

101 份 BOSS 直聘推荐页截图（真实数据，未入库）：

- 101/101 成功，年龄/学历/年限/职位/第一段工作填充 101，薪资 92（9 份兼职未填）。
- 单份中位约 0.8 秒；`--concurrency 4`跑完 101 份约 48 秒。
- 字段层 0 次云端调用。
- 12 份人工标注 71 个有效格：Vision 53/71、PP-OCR 68/71、双引擎合并 70/71；修掉两处真实 bug 后语义 71/71（逐字 70/71，1 处仅分隔符差异）。

这些数字只代表字段层抽取，不代表简历内容判断。

## 边界

- 只支持 macOS；Linux 可用 PP-OCR，但字段几何规则未在 Linux 实测。
- 一张图/一个 PDF 按一份简历处理。PDF 多页时取第一页有足够文字的页；一图多份简历不切分。
- 截图必须包含简历顶部（姓名、年龄/学历/年限、期望职位/薪资）。
- 手写、艺术字、强反光、宽度小于 600px 的图识别率明显下降。
- 输出是辅助录入，`issues`非空或`confidence`低的行建议抽查。

## 隐私

- 图片、OCR 文本、字段都在本机处理，不发网络请求。
- `--redact`可把姓名和文件名替换为序号，适合把结果表发出去评审。
- 仓库内`fixtures/`是合成简历（张伟），不含任何真实候选人信息。

## 开发

```bash
node scripts/selftest.js          # 合成数据回归（需macOS与原生组件）
node scripts/extract_fields.js --dir fixtures --profile generic-resume
python3 scripts/score_fields.py --truth truth.csv --pred out/fields.csv
```

GitHub Actions只跑JS语法与JSON配置检查；OCR回归依赖macOS Vision，需在本地跑`npm run selftest`。

核心分层：

- `assets/ocr-core/engines.js`：Vision / PP-OCR 探测与调用。
- `assets/ocr-core/fields.js`：字段算法（几何+文本规则，可读JS，改完直接生效）。
- `assets/ocr-core/pipeline.js`：图片/PDF→OCR→字段，双版式兜底。
- `profiles/`：版式画像。

## License

MIT