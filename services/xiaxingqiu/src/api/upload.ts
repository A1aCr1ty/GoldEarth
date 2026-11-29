import { apiPost, putToOss } from './client';
import { EP } from './endpoints';
import { normalizeImageAssetsForSubmit } from './normalize';
import type { Raw } from './types';

export interface UploadTask {
  id: string;
  file: File;
}

export interface UploadUpdate {
  status: 'queued' | 'uploading' | 'ready' | 'error';
  asset?: Raw | null;
  error?: string;
  /** 0~1 的上传进度（仅 uploading 阶段有意义）。 */
  progress?: number;
}

/** 上传一张图片：创建凭证 → 经后端转发到 OSS → complete 换取 asset。 */
export async function uploadImageFile(
  file: File,
  bizType: string,
  onProgress?: (ratio: number) => void,
): Promise<Raw> {
  const ct = file.type || 'image/jpeg';
  const ticket = await apiPost<Raw>(EP.mediaUploadTicket, {
    biz_type: bizType,
    file_name: file.name,
    file_size: file.size,
    content_type: ct,
  });
  await putToOss(
    String(ticket.upload_url),
    String(ticket.upload_method || 'PUT'),
    (ticket.upload_headers || {}) as Record<string, string>,
    file,
    onProgress,
  );
  return apiPost<Raw>(EP.mediaComplete, {
    upload_id: ticket.upload_id,
    biz_type: bizType,
    object_key: ticket.object_key,
  });
}

/** 批量上传，有限并发并按稳定 id 回报每张图片的状态；上限由调用方控制。 */
export async function uploadMany(
  tasks: UploadTask[],
  bizType: string,
  onUpdate: (id: string, update: UploadUpdate) => void,
): Promise<void> {
  // 有限并发：多图上传明显更快，同时避免一次性占满连接。
  let cursor = 0;
  const worker = async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      onUpdate(task.id, { status: 'uploading', progress: 0 });
      try {
        const asset = await uploadImageFile(task.file, bizType, (ratio) => {
          onUpdate(task.id, { status: 'uploading', progress: ratio });
        });
        onUpdate(task.id, { status: 'ready', asset, progress: 1 });
      } catch (e) {
        onUpdate(task.id, { status: 'error', asset: null, error: (e as Error).message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, tasks.length) }, () => worker()));
}

export { normalizeImageAssetsForSubmit };
