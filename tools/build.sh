#!/bin/sh
# Rebuild web/ bundles from src/ (requires: npm i)
set -e
npx esbuild src/main.js --bundle --format=iife --target=chrome105 --minify --outfile=web/app.js
npx esbuild src/asr-worker.js --bundle --format=esm --target=chrome113 --minify --outfile=web/asr-worker.js
mkdir -p web/ort && cp node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.* web/ort/
