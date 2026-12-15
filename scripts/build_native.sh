#!/usr/bin/env bash
# 编译原生组件（仅macOS）：Vision文字识别 + PDF逐页渲染。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p assets/ocr-core/bin
SDK=$(xcrun --show-sdk-path 2>/dev/null || true)
FLAGS=(-O2 -fobjc-arc -arch arm64 -arch x86_64)
[ -n "$SDK" ] && FLAGS+=(-isysroot "$SDK")

clang "${FLAGS[@]}" -framework Foundation -framework Vision -framework ImageIO -framework CoreGraphics \
  native/vision_ocr.m -o assets/ocr-core/bin/vision_ocr

clang "${FLAGS[@]}" -framework Foundation -framework CoreGraphics -framework ImageIO \
  native/pdf_render.m -o assets/ocr-core/bin/pdf_render

chmod +x assets/ocr-core/bin/vision_ocr assets/ocr-core/bin/pdf_render
echo "built: assets/ocr-core/bin/{vision_ocr,pdf_render}"
