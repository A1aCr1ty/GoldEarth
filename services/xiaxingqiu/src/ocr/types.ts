export interface RecognizeOutcome {
  /** 识别出的文本（已 trim）；空串表示识别完成但没文字。 */
  text: string;
  /** 是否命中内存缓存（命中则未真正跑识别）。 */
  cached: boolean;
}

/** OCR 产线阶段，worker 上报给主线程用于进度提示和分阶段超时。 */
export type OcrStage = 'image' | 'engine' | 'predict';
