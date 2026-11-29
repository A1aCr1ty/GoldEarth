#!/usr/bin/env node
/**
 * 补齐灯箱 OCR 的二进制资产（约 50MB，不进源码库，clone 后由本脚本自动补齐）：
 *
 *   public/ocr/PP-OCRv5_mobile_{det,rec}_onnx_infer.tar
 *       模型包 —— 百度 PaddleX 官方发布桶（PaddleOCR 官方发布物）直链下载，
 *       SHA256 校验通过才落盘。
 *   public/ort/ort-wasm-simd-threaded.jsep.{mjs,wasm}
 *       ONNX Runtime Web 运行时 —— 不走网络，直接从 node_modules/onnxruntime-web/dist
 *       拷贝（npm install 已经下过一份）。
 *
 * 挂在 postinstall / prebuild 上，幂等：文件在且校验过就跳过。
 * 任何一步失败只警告、exit 0 —— 缺资产绝不让 install/build 挂掉。
 * 运行时有兜底：本地资产缺失时 OCR 会直接用官方 URL 加载（见 paddle.worker.ts）。
 */

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, createReadStream, writeFileSync, copyFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_DIR = join(ROOT, 'public', 'ocr');
const ORT_DIR = join(ROOT, 'public', 'ort');

// 与 @paddleocr/paddleocr-js 内置注册表同源（paddle3.0.0 官方 ONNX 推理包）。
const MODEL_REMOTE_BASE = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0';
const MODELS = [
  {
    file: 'PP-OCRv5_mobile_det_onnx_infer.tar',
    sha256: '781056046c9ed77a15c94681605db6a0f62317c2e9cce6931c71da2478d4bc30',
  },
  {
    file: 'PP-OCRv5_mobile_rec_onnx_infer.tar',
    sha256: 'f7e792bc836f36e7ef895ad47c426d75b0b75b1650caa6d63fe9418441ffba8c',
  },
];
const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

function warn(msg) {
  console.warn(`[fetch-ocr-assets] ${msg}`);
}

function sha256File(file) {
  return new Promise((res, rej) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => res(hash.digest('hex')))
      .on('error', rej);
  });
}

// 单次下载超时：宁可放弃交给运行时兜底，也不能让 npm install / npm run build
// 被慢网卡住（无显式超时时 Node 底层要 300 秒才断，重试一次最坏拖近 10 分钟）。
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** 下载到临时文件，SHA256 对上才原子落盘；不对就删掉，下次重试。 */
async function fetchModel(model, attempt = 1) {
  const dest = join(MODEL_DIR, model.file);
  if (existsSync(dest)) {
    if ((await sha256File(dest)) === model.sha256) return 'cached';
    rmSync(dest, { force: true }); // 校验不过的残留不能当缓存
  }
  const tmp = `${dest}.part`;
  try {
    const res = await fetch(`${MODEL_REMOTE_BASE}/${model.file}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const digest = createHash('sha256').update(buf).digest('hex');
    if (digest !== model.sha256) throw new Error(`SHA256 不匹配（期望 ${model.sha256.slice(0, 12)}…，实际 ${digest.slice(0, 12)}…）`);
    writeFileSync(tmp, buf);
    renameSync(tmp, dest);
    return 'downloaded';
  } catch (e) {
    rmSync(tmp, { force: true });
    if (attempt < 2) return fetchModel(model, attempt + 1); // 网络抖动重试一次
    throw e;
  }
}

/** 从 node_modules 拷 ORT 运行时；找不到包（pnpm 严格布局等）就报缺，交给运行时兜底。 */
function copyOrt() {
  const require = createRequire(join(ROOT, 'package.json'));
  let distDir;
  try {
    // exports 的 require 条件落在 dist/ 内，dirname 即运行时文件目录。
    distDir = dirname(require.resolve('onnxruntime-web'));
  } catch {
    throw new Error('未找到 node_modules/onnxruntime-web（npm install 后重试）');
  }
  let copied = 0;
  for (const file of ORT_FILES) {
    const dest = join(ORT_DIR, file);
    if (existsSync(dest)) continue;
    const src = join(distDir, file);
    if (!existsSync(src)) throw new Error(`运行时文件缺失：${pathToFileURL(src)}`);
    copyFileSync(src, dest);
    copied += 1;
  }
  return copied > 0 ? 'copied' : 'cached';
}

async function main() {
  mkdirSync(MODEL_DIR, { recursive: true });
  mkdirSync(ORT_DIR, { recursive: true });

  // 两个模型并行下载：网络黑洞时最坏耗时 = 超时×重试，而不是逐个叠加。
  await Promise.all(
    MODELS.map(async (model) => {
      try {
        const how = await fetchModel(model);
        if (how === 'downloaded') console.log(`[fetch-ocr-assets] 已下载 ${model.file}`);
      } catch (e) {
        warn(`${model.file} 失败：${e.message} —— 不影响安装/构建，OCR 将在运行时直接用官方 URL 加载`);
      }
    }),
  );
  try {
    if (copyOrt() === 'copied') console.log('[fetch-ocr-assets] 已从 node_modules 拷贝 ORT wasm 运行时');
  } catch (e) {
    warn(`ORT wasm：${e.message} —— 不影响安装/构建，OCR 将在运行时走 CDN 兜底`);
  }
}

// 无论成败都不阻断 npm install / npm run build。
main().catch((e) => warn(`意外错误：${e.message}`));
