---
name: resume-screenshot-fields
description: 把简历截图或PDF批量转成结构化字段（年龄/学历/工作年限/期望职位/期望薪资/第一段工作经历起止），纯本地OCR，不上传云端。当用户说「这批截图转成表格」「简历面板识别」「截图里的候选人信息提出来」「PDF简历批量抽取字段」时使用。
---

# 简历截图/PDF字段抽取

本地OCR把简历截图/PDF抽成六字段表：年龄、学历、工作年限、期望职位、期望薪资、第一段工作经历起止。不上传图片、不调云端模型。

> **当前适配范围（2026-12）**
>
> - 已支持：BOSS直聘推荐页/沟通列表的简历面板截图；附件简历（图片或PDF）。
> - 占位适配：`liepin-panel`、`zhilian-panel`按公开网页截图起草，未用真实样本验证；前程无忧、拉勾等尚未建画像。`generic-resume`为实验性通用版式；未验证版式会标`needsManual=1`。
> - 不支持：一图多份简历、手写简历、非中文简历。

## 环境

- macOS（用系统Vision做正文识别，PP-OCR做补位；Linux只能用PP-OCR，精度会降）。
- Node.js ≥18，Xcode Command Line Tools。
- PP-OCR可选：`python3 -c "import paddleocr"`能导入就自动启用；没有也能跑，只是补位能力弱一些。

## 安装

```bash
bash scripts/build_native.sh   # 编译Vision识别与PDF渲染，只需一次
node scripts/selftest.js      # 合成简历自检，应输出SELFTEST OK
```

## 用法

```bash
# 整个目录
node scripts/extract_fields.js --dir ./screenshots --out ./out

# 指定文件
node scripts/extract_fields.js --files a.png,b.png --out ./out

# 指定版式画像
node scripts/extract_fields.js --dir ./screenshots --profile generic-resume

# PDF（多页取第一页有足够文字的页）
node scripts/extract_fields.js --dir ./pdfs --profile generic-resume
```

常用参数：

| 参数 | 说明 |
|---|---|
| `--dir` / `--files` | 输入目录，或逗号分隔的文件列表 |
| `--out` | 输出目录，默认输入目录下`ocr-out` |
| `--profile` | `auto`（默认，先boss-panel再generic兜底）/`boss-panel`/`generic-resume`/`liepin-panel`/`zhilian-panel`/自定义JSON路径；后两个为未验证占位画像 |
| `--limit` | 只跑前N张，用于试跑 |
| `--concurrency` | 并发数，默认4 |
| `--resume` | 跳过输出目录里已成功的文件，断点续跑 |
| `--baseline` | 与基线CSV逐格比对，只报差异 |
| `--redact` | 脱敏：姓名替换为`候选人N`，文件名替换为序号 |

输出：

- `fields.csv`：每份一行，含`confidence`（六字段填充比例）与`issues`（缺失/异常原因）。
- `pages.jsonl`：文件→姓名、文本长度。
- `summary.json`：填充率、引擎分布、耗时、失败清单。

## 版式画像

版式差异写在`profiles/*.json`，不改代码：

```json
{
  "id": "my-layout",
  "expectationLabels": ["期望职位", "求职意向"],
  "sections": ["工作经历", "教育经历", "项目经历", "个人优势", "查看全部"]
}
```

- `expectationLabels`：期望职位所在的标题叫法。
- `sections`：正文区块标题，用于截断期望行，防止把「工作经历」第一条读成期望职位。

新平台只要加一个JSON，用`--profile ./my-layout.json`即可。未知版式先用`generic-resume`，仍抽不出会标`needsManual=1`，交人工或上层模型处理，不硬猜。猎聘/智联占位画像的观察记录见`docs/platform-reference.md`，未校准前不要当作已支持平台。

## 可靠性与边界

- 字段层不调云端；`--profile auto`只做本地双版式尝试。
- 截图/PDF必须包含简历顶部（姓名、年龄/学历/年限、期望职位/薪资）。
- 一图/一个PDF按一份简历处理；一图多份简历不切分，会按整图识别并可能标`needsManual`。
- 手写、艺术字、强反光、低分辨率（宽<600px）识别率明显下降。
- 输出是辅助录入，不替代人工复核；`issues`非空的行建议抽查。

## 参考

- `references/field-spec.md`：六个字段的取值规范与常见坑。
- `references/pitfalls.md`：真实踩过的OCR坑与修复方式。
- `profiles/`：内置版式。
- `assets/ocr-core/`：内置OCR与字段算法，不依赖外部程序。