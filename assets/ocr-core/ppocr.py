#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
本地 PP-OCR（rapidocr_onnxruntime）带坐标输出，供 src/ocr 流水线读取。

用法:
    python ocr_ppocr.py <image_path>
输出（stdout，单行 JSON）:
    {"ms":1234,"engine":"ppocr","lines":[{"t":"文本","x":12,"y":34,"w":56,"h":18,"conf":0.97}]}
坐标是像素，原点左上。

说明:
- 只在本机装了 rapidocr_onnxruntime 时可用；没装则退出码 3，Node 端跳过该引擎。
- 与 ocr_rapid.py（Tesseract）、ocr_paddle.py（EasyOCR）互不影响，旧调用方式不变。
"""
import json
import os
import sys
import time

# 关掉 onnxruntime / rapidocr 的冗余日志
os.environ.setdefault("ORT_LOGGING_LEVEL", "3")
os.environ.setdefault("GLOG_minloglevel", "2")


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "no image path"}, ensure_ascii=False))
        return 2
    img = sys.argv[1]
    if not os.path.isfile(img):
        print(json.dumps({"error": "image not found"}, ensure_ascii=False))
        return 2

    try:
        from rapidocr_onnxruntime import RapidOCR
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("rapidocr_onnxruntime not available: %s\n" % e)
        return 3

    t0 = time.time()
    try:
        engine = RapidOCR()
        result, _ = engine(img)
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("ppocr failed: %s\n" % e)
        return 4

    lines = []
    for item in result or []:
        try:
            box, text, score = item[0], item[1], item[2]
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            x, y = min(xs), min(ys)
            w, h = max(xs) - x, max(ys) - y
            if not str(text).strip():
                continue
            lines.append({
                "t": str(text),
                "x": round(x, 1),
                "y": round(y, 1),
                "w": round(w, 1),
                "h": round(h, 1),
                "conf": round(float(score), 4),
            })
        except Exception:
            continue

    ms = int((time.time() - t0) * 1000)
    print(json.dumps({"ms": ms, "engine": "ppocr", "lines": lines}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())