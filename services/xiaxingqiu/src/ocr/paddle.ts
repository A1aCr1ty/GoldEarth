// 灯箱图片 OCR：官方 PaddleOCR.js（PP-OCRv5 mobile），全部资源同源自托管。
//
// 设计要点（沿用旧 Tesseract 实现的结构，灯箱侧接口完全不变）：
//  - 懒加载：首次调用才创建 worker（Vite 把 paddle.worker.ts 打成独立 module chunk，
//    并连带把 10MB 的 OpenCV.js 与 ONNX Runtime 挪出主包）。
//  - 单例：worker 创建后保留到页面卸载，灯箱反复开关都复用同一个。
//  - 绕开跨域：图片通过同源 /img 代理拉取（在 worker 内 fetch，相对路径解析为同源）。
//  - 结果按 URL 缓存：同一张图（含多张切换来回切）不重复识别。
//  - 超时分阶段：引擎下载/初始化在弱网下可能要好几分钟，不能算进识别超时；
//    只有 predict 阶段施加严格上限。引擎阶段留一个宽松兜底，避免下载真卡死时
//    无限转圈（worker 挂在 predict 里没有任何自救手段）。
//
// 与旧实现的差异：检测模型的限边由 SDK 内部按 textDetLimitSideLen 处理，
// 不再做 MAX_SIDE 缩放；文本按检测行分段返回，用换行拼接。

import type { OcrStage, RecognizeOutcome } from './types';

interface Pending {
  resolve: (text: string) => void;
  reject: (e: Error) => void;
  onStage?: (stage: OcrStage) => void;
  timer?: ReturnType<typeof setTimeout>;
}

// predict（真正的识别）严格 45 秒：单线程手机上 PP-OCRv5 mobile 正常是
// 十秒级，45 秒还没出来一定是卡死了。
const PREDICT_TIMEOUT_MS = 45_000;
// 引擎下载 + 初始化：弱网拉 ~20MB 模型加解析，几分钟都正常，给 5 分钟兜底。
const ENGINE_TIMEOUT_MS = 5 * 60_000;

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
const resultCache = new Map<string, string>();

/** 识别卡死时：reject 所有挂起的任务并丢弃 worker，下次调用重建。 */
function killWorker(reason: string): void {
  for (const job of pending.values()) {
    if (job.timer) clearTimeout(job.timer);
    job.reject(new Error(reason));
  }
  pending.clear();
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

function getWorker(): Worker {
  if (!worker) {
    // 静态可分析的相对路径 + import.meta.url：Vite 识别这个模式，
    // 把 worker 打成同源 ES module chunk（不落进主包）。
    const w = new Worker(new URL('./paddle.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as {
        id: number;
        kind: string;
        text?: string;
        message?: string;
        stage?: OcrStage;
      };
      const job = pending.get(data.id);
      if (!job) return;
      if (data.kind === 'stage') {
        job.onStage?.(data.stage as OcrStage);
        // 每进入一个新阶段就重置计时：只有 predict 阶段用严格上限。
        if (job.timer) clearTimeout(job.timer);
        const limit = data.stage === 'predict' ? PREDICT_TIMEOUT_MS : ENGINE_TIMEOUT_MS;
        job.timer = setTimeout(() => {
          const hint =
            data.stage === 'predict'
              ? '识别超时（超过 45 秒未出结果），请重试'
              : '识别引擎加载超时，请检查网络后重试';
          killWorker(hint);
        }, limit);
        return;
      }
      pending.delete(data.id);
      if (job.timer) clearTimeout(job.timer);
      if (data.kind === 'success') job.resolve(data.text ?? '');
      else job.reject(new Error(data.message ?? '识别失败'));
    });
    // worker 脚本本身加载失败（网络问题、构建产物缺失）时，挂起的调用全部拒绝，
    // 并丢弃 worker 以便下次重建。
    w.addEventListener('error', () => {
      killWorker('OCR 引擎加载失败');
    });
    worker = w;
  }
  return worker;
}

/** 对一张图做 OCR，结果按 URL 缓存。失败抛错，由调用方兜底提示。 */
export async function recognizeText(
  imageUrl: string,
  opts?: { width?: number; height?: number; onStage?: (stage: OcrStage) => void },
): Promise<RecognizeOutcome> {
  const cached = resultCache.get(imageUrl);
  if (cached !== undefined) return { text: cached, cached: true };

  const id = (seq += 1);
  const text = await new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject, onStage: opts?.onStage });
    getWorker().postMessage({
      id,
      kind: 'recognize',
      url: imageUrl,
      width: opts?.width,
      height: opts?.height,
    } as const);
  });
  resultCache.set(imageUrl, text);
  return { text, cached: false };
}

/** 清掉某张图的缓存（一般不需要；切图不删，留给来回切的用户）。 */
export function invalidateOcrCache(imageUrl: string): void {
  resultCache.delete(imageUrl);
}
