import type { ClipboardEvent } from 'react';
import type { Raw } from '../../api/types';

export type ComposerImageStatus = 'queued' | 'uploading' | 'ready' | 'error';

/**
 * 编辑器里的图片项。新增的图片保留原始 File，失败后才能在前端重试；
 * 编辑已有内容时塞进来的图只有服务端 asset（没有 File），这类图不能重试、
 * 只能移除后重新选择。
 */
export interface ComposerImage {
  id: string;
  file?: File;
  asset: Raw | null;
  status: ComposerImageStatus;
  error?: string;
  /** 0~1 的上传进度，仅 uploading 阶段用来画进度环。 */
  progress?: number;
}

export function createComposerImageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function imageFilesFromClipboard(event: ClipboardEvent): File[] {
  return Array.from(event.clipboardData?.items || [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}
