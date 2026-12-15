#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
字段准确率评分：把程序抽出来的 fields.csv 和人工标注的 ground-truth.csv 逐格对比。

用法:
    python score_fields.py --truth truth.csv --pred fields.csv [--key name]

truth.csv 必需列: name,age,education,workYears,position,salary,firstJob
pred.csv  必需列: name 或 file + 上面六列

输出: 每字段准确率、总体准确率、不一致明细（最多30条）。退出码 0。
"""
import argparse
import csv
import sys

FIELDS = ["age", "education", "workYears", "position", "salary", "firstJob"]


def norm(v):
    if v is None:
        return ""
    s = str(v).strip()
    for ch in [" ", "\t", "|", "丨", "·", "•"]:
        s = s.replace(ch, "")
    return s.lower()


def load(path, key):
    rows = {}
    with open(path, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            k = (r.get(key) or "").strip()
            if k:
                rows[k] = r
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--truth", required=True)
    ap.add_argument("--pred", required=True)
    ap.add_argument("--key", default="name")
    a = ap.parse_args()

    truth = load(a.truth, a.key)
    pred_key = a.key if a.key != "name" else "name"
    try:
        pred = load(a.pred, pred_key)
    except Exception:
        pred = load(a.pred, "file")

    if not truth:
        print("truth.csv 为空", file=sys.stderr)
        return 2

    stats = {k: [0, 0] for k in FIELDS}
    misses = []
    for name, t in truth.items():
        p = pred.get(name)
        for k in FIELDS:
            tv = norm(t.get(k))
            if not tv:
                continue  # 真值为空不参与打分
            stats[k][1] += 1
            pv = norm((p or {}).get(k))
            if pv == tv:
                stats[k][0] += 1
            elif len(misses) < 30:
                misses.append((name, k, t.get(k), (p or {}).get(k)))

    total_ok = sum(v[0] for v in stats.values())
    total_n = sum(v[1] for v in stats.values())
    print(f"{'字段':<10}{'正确':>6}{'总数':>6}{'准确率':>9}")
    for k in FIELDS:
        ok, n = stats[k]
        print(f"{k:<10}{ok:>6}{n:>6}{(ok / n * 100 if n else 0):>8.1f}%")
    print("-" * 31)
    print(f"{'总体':<10}{total_ok:>6}{total_n:>6}{(total_ok / total_n * 100 if total_n else 0):>8.1f}%")

    if misses:
        print("\n不一致明细:")
        for m in misses:
            print(f"  {m[0]:<8}{m[1]:<14}真值={m[2]!r:<24} 识别={m[3]!r}")
    return 0


if __name__ == "__main__":
    sys.exit(main())