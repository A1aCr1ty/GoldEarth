// 灯箱图片 OCR 的 worker 端：运行官方 PaddleOCR.js（PP-OCRv5 mobile，ONNX Runtime Web）。
//
// 为什么自己写 worker 而不用 SDK 内置的 worker:true：
//  SDK 内部用 `new Worker(new URL('./assets/worker-entry-*.js', import.meta.url))`
//  创建 worker，这条语句在 node_modules 依赖里，Vite 的依赖预打包不能正确处理它
//  （产物的相对路径会指向不存在的位置）。把 PaddleOCR 放在我们自己的 worker 源码里
//  （worker:false，产线在 worker 内同步跑），worker 由 Vite 打成同源 module chunk，
//  CSP script-src 'self' 直接放行，也不需要 blob URL。
//
// 资产加载：同源优先，官方源兜底。
//  - 模型 tar：static/ocr/PP-OCRv5_mobile_{det,rec}_onnx_infer.tar（scripts/fetch-ocr-assets.mjs
//    在 install/build 时从百度 PaddleX 官方桶补齐，不进源码库）。本地缺失时直接用
//    官方桶 URL 加载——那正是 SDK 内置注册表的出处，CORS 反射任意 Origin。
//  - ORT wasm：static/ort/ort-wasm-simd-threaded.jsep.{mjs,wasm}（fetch 脚本从
//    node_modules 拷贝）。缺失时走 npmmirror 上同版本的 onnxruntime-web dist。
//  - OpenCV.js 的 wasm 已内联为 base64 data URI，无需额外托管。
//
// 线程数按环境特征决定（见下方 numThreads）：跨域隔离（COOP/COEP）时用多核，
// 否则单线程。隔离头由 server.js / vite.config.mts 统一下发，COEP 用
// credentialless 模式——本站跨域 OSS 图片只用于展示、不做 canvas 像素回读，
// 不会因跨域资源策略裂图。

import { PaddleOCR } from '@paddleocr/paddleocr-js';
import type { OcrStage } from './types';

type OcrEngine = Awaited<ReturnType<typeof PaddleOCR.create>>;

// 由 vite define 注入，与 node_modules 里的 onnxruntime-web 版本一致，
// 保证 CDN 兜底拉到的 wasm/glue 与 SDK 的 JS API 同版。
declare const __ORT_VERSION__: string;

const DET_FILE = 'PP-OCRv5_mobile_det_onnx_infer.tar';
const REC_FILE = 'PP-OCRv5_mobile_rec_onnx_infer.tar';
const MODEL_BASE = '/ocr';
// 与 @paddleocr/paddleocr-js 内置注册表同源（官方 ONNX 推理包发布桶）。
const MODEL_REMOTE_BASE = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0';
const ORT_LOCAL_PATHS = '/ort/';
// npm 镜像（阿里）作 ORT 兜底：jsdelivr 在国内网络下经常不可达（实测 Electron
// 里直接 fetch 失败），npmmirror 国内外都稳。路径格式：<包>/<版本>/files/<目录>。
const ORT_REMOTE_PATHS = `https://registry.npmmirror.com/onnxruntime-web/${__ORT_VERSION__}/files/dist/`;
const ORT_PROBE = 'ort-wasm-simd-threaded.jsep.mjs';
// 识别输入长边上限。检测模型内部本来就会把图缩到 960，提前压到 1440 既不损精度，
// 又把解码后的位图（手机拍的 4000×3000 解成 RGBA ≈ 48MB）挡在 worker 内存红线
// 之外——这是手机端识别卡死/OOM 的主要来源。
const OCR_MAX_SIDE = 1440;

let enginePromise: Promise<OcrEngine> | null = null;

/**
 * 资产是否在同源路径上（fetch 脚本补齐后才会在）。HEAD 探测一次：
 * content-type 不能是 HTML——SPA 回退会对未知路径返回 index.html，只看 status 会误判。
 */
async function assetAvailable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok && !(res.headers.get('content-type') ?? '').includes('text/html');
  } catch {
    return false;
  }
}

async function getEngine(): Promise<OcrEngine> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [hasDet, hasRec, hasOrt] = await Promise.all([
        assetAvailable(`${MODEL_BASE}/${DET_FILE}`),
        assetAvailable(`${MODEL_BASE}/${REC_FILE}`),
        assetAvailable(`${ORT_LOCAL_PATHS}${ORT_PROBE}`),
      ]);
      const ocr = await PaddleOCR.create({
        textDetectionModelName: 'PP-OCRv5_mobile_det',
        textDetectionModelAsset: {
          url: hasDet ? `${MODEL_BASE}/${DET_FILE}` : `${MODEL_REMOTE_BASE}/${DET_FILE}`,
        },
        textRecognitionModelName: 'PP-OCRv5_mobile_rec',
        textRecognitionModelAsset: {
          url: hasRec ? `${MODEL_BASE}/${REC_FILE}` : `${MODEL_REMOTE_BASE}/${REC_FILE}`,
        },
        worker: false, // 跑在本 worker 内，不再嵌套 SDK 的 worker
        ortOptions: {
          backend: 'wasm',
          wasmPaths: hasOrt ? ORT_LOCAL_PATHS : ORT_REMOTE_PATHS,
          // 多线程 wasm 需要 SharedArrayBuffer，而它要求页面处于跨域隔离环境
          // （COOP/COEP 头）。非隔离环境下硬开线程会报错或静默退化，这里按环境
          // 特征决定：隔离了就用多核（上限 8，识别是计算密集型，太多线程反而
          // 抢 CPU），没隔离就老老实实单线程。
          numThreads: self.crossOriginIsolated
            ? Math.min(navigator.hardwareConcurrency || 4, 8)
            : 1,
          simd: true,
        },
      });
      await ocr.initialize();
      return ocr;
    })().catch((e) => {
      // 引擎初始化失败则清掉 promise，下次调用可重试
      enginePromise = null;
      throw e;
    });
  }
  return enginePromise;
}

/** 解码图片并把长边压到 OCR_MAX_SIDE 以下，避免在 worker 里持有全尺寸位图。 */
async function decodeCapped(
  blob: Blob,
  dims?: { width?: number; height?: number },
): Promise<ImageBitmap> {
  const w = Number(dims?.width) || 0;
  const h = Number(dims?.height) || 0;
  if (w > 0 && h > 0) {
    // 已知尺寸：createImageBitmap 的 resize 选项让浏览器在解码时就直接输出目标
    // 尺寸，不必先分配全尺寸位图再缩，内存峰值最低。不支持该选项的浏览器会忽略
    // 参数返回原图，退化为现在的行为，不会报错。
    const long = Math.max(w, h);
    if (long > OCR_MAX_SIDE) {
      const scale = OCR_MAX_SIDE / long;
      return createImageBitmap(blob, {
        resizeWidth: Math.max(1, Math.round(w * scale)),
        resizeHeight: Math.max(1, Math.round(h * scale)),
        resizeQuality: 'high',
      });
    }
    return createImageBitmap(blob);
  }
  // 尺寸未知：先解码再缩，峰值会高一些，但只在调用方没传宽高时发生。
  const full = await createImageBitmap(blob);
  const long = Math.max(full.width, full.height);
  if (long <= OCR_MAX_SIDE) return full;
  const scale = OCR_MAX_SIDE / long;
  const canvas = new OffscreenCanvas(Math.round(full.width * scale), Math.round(full.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    full.close();
    throw new Error('无法创建画布上下文');
  }
  ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
  full.close();
  return canvas.transferToImageBitmap();
}

/** 通过同源代理拉图，返回可交给识别产线的 Blob。 */
async function fetchImageBlob(imageUrl: string): Promise<Blob> {
  const res = await fetch(`/img?url=${encodeURIComponent(imageUrl)}`);
  if (!res.ok) throw new Error(`图片拉取失败（${res.status}）`);
  const blob = await res.blob();
  if (!blob.size) throw new Error('图片内容为空');
  return blob;
}

interface RecognizeMessage {
  id: number;
  kind: 'recognize';
  url: string;
  width?: number;
  height?: number;
}

interface SuccessMessage {
  id: number;
  kind: 'success';
  text: string;
}

interface ErrorMessage {
  id: number;
  kind: 'error';
  message: string;
}

// 阶段进度：主线程据此更新提示文案，并只在 predict 阶段施加严格超时
// （下载模型和解码图片不应计入识别超时）。
interface StageMessage {
  id: number;
  kind: 'stage';
  stage: OcrStage;
}

type OutgoingMessage = SuccessMessage | ErrorMessage | StageMessage;

async function handleRecognize(msg: RecognizeMessage): Promise<string> {
  post({ id: msg.id, kind: 'stage', stage: 'image' });
  const blob = await fetchImageBlob(msg.url);

  // 引擎初始化（下载 ~20MB 模型）与图片解码并行：弱网下模型下载是长尾，
  // 不能让它串在解码前面。
  post({ id: msg.id, kind: 'stage', stage: 'engine' });
  const engineTask = getEngine();
  const bitmapTask = decodeCapped(blob, { width: msg.width, height: msg.height });
  const [engine, bitmap] = await Promise.all([engineTask, bitmapTask]);

  post({ id: msg.id, kind: 'stage', stage: 'predict' });
  // predict 直接收 ImageBitmap（SDK 的 sourceToImageBitmap 对 ImageBitmap 原样放行），
  // 跳过 SDK 内部的全尺寸解码。
  const [result] = await engine.predict(bitmap);
  if (!result) return '';
  return result.items
    .map((item) => item.text.trim())
    .filter((text) => text.length > 0)
    .join('\n');
}

function post(msg: OutgoingMessage): void {
  (self as unknown as Worker).postMessage(msg);
}

(self as unknown as Worker).addEventListener('message', async (event: MessageEvent<RecognizeMessage>) => {
  const msg = event.data;
  if (!msg || msg.kind !== 'recognize') return;
  try {
    const text = await handleRecognize(msg);
    post({ id: msg.id, kind: 'success', text });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : '识别失败';
    post({ id: msg.id, kind: 'error', message });
  }
});
