import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadMany, type UploadUpdate } from '../../api/upload';
import type { Raw } from '../../api/types';
import { createComposerImageId, type ComposerImage } from './imageTypes';

interface Options {
  max: number;
  bizType: string;
  onError?: (message: string) => void;
}

/**
 * 发帖、评论、回复共用的图片上传状态。
 * 用稳定 id 关联上传任务，避免删除/重排图片后按数组下标回写错位。
 */
export function useComposerImages({ max, bizType, onError }: Options) {
  const [images, setImages] = useState<ComposerImage[]>([]);
  const imagesRef = useRef<ComposerImage[]>([]);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const applyUpdate = useCallback((id: string, update: UploadUpdate) => {
    setImages((previous) => {
      const next = previous.map((item) => (
        item.id === id
          ? {
              ...item,
              status: update.status,
              asset: update.asset ?? item.asset,
              error: update.error,
              // 状态切换时重置进度；uploading 期间的进度更新覆盖它。
              progress: update.status === 'uploading' ? (update.progress ?? 0) : update.status === 'ready' ? 1 : 0,
            }
          : item
      ));
      imagesRef.current = next;
      return next;
    });
    if (update.status === 'error' && update.error) onErrorRef.current?.(update.error);
  }, []);

  const startUpload = useCallback((items: Array<{ id: string; file: File }>) => {
    if (!items.length) return;
    void uploadMany(items, bizType, applyUpdate);
  }, [applyUpdate, bizType]);

  const addFiles = useCallback((files: File[]) => {
    const valid = files.filter((file) => file.type.startsWith('image/'));
    const room = Math.max(0, max - imagesRef.current.length);
    const selected = valid.slice(0, room);
    if (!selected.length) return;

    // 新选的文件一定带 File（只有编辑旧内容塞进来的图才没有），收窄类型给上传用
    const next = selected.map((file): ComposerImage & { file: File } => ({
      id: createComposerImageId(),
      file,
      asset: null,
      status: 'queued',
    }));
    imagesRef.current = [...imagesRef.current, ...next];
    setImages(imagesRef.current);
    startUpload(next.map(({ id, file }) => ({ id, file })));
  }, [max, startUpload]);

  const remove = useCallback((id: string) => {
    imagesRef.current = imagesRef.current.filter((item) => item.id !== id);
    setImages(imagesRef.current);
  }, []);

  const move = useCallback((fromId: string, toId: string) => {
    const current = imagesRef.current;
    const fromIndex = current.findIndex((item) => item.id === fromId);
    const toIndex = current.findIndex((item) => item.id === toId);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    const next = [...current];
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
    imagesRef.current = next;
    setImages(next);
  }, []);

  const retry = useCallback((id: string) => {
    const item = imagesRef.current.find((candidate) => candidate.id === id);
    if (!item) return;
    // 编辑已有内容时塞进来的图没有原始 File，无法在前端重试。
    if (!item.file) return;
    applyUpdate(id, { status: 'queued', asset: null });
    startUpload([{ id: item.id, file: item.file }]);
  }, [applyUpdate, startUpload]);

  const reset = useCallback(() => {
    imagesRef.current = [];
    setImages([]);
  }, []);

  /**
   * 编辑已有内容时把服务端已有的图片 asset 直接装入（没有 File，不能再上传/重试）。
   * 上限仍按 max 截断，保持和新增图片一致的约束。
   */
  const seed = useCallback((assets: Raw[]) => {
    const room = Math.max(0, max - imagesRef.current.length);
    if (!room) return;
    const next = assets
      .filter((a) => a && typeof a === 'object')
      .slice(0, room)
      .map((asset): ComposerImage => ({ id: createComposerImageId(), asset, status: 'ready' }));
    if (!next.length) return;
    imagesRef.current = [...imagesRef.current, ...next];
    setImages(imagesRef.current);
  }, [max]);

  const allReady = images.every((item) => item.status === 'ready' && Boolean(item.asset));
  const hasPending = images.some((item) => item.status === 'queued' || item.status === 'uploading');
  const hasErrors = images.some((item) => item.status === 'error');
  const assets = images.filter((item) => item.status === 'ready' && item.asset).map((item) => item.asset as Raw);

  return { images, addFiles, remove, move, retry, reset, seed, allReady, hasPending, hasErrors, assets };
}
