import { useState } from 'react';
import { imageSize, mediaUrl } from '../../api/normalize';
import { Icon } from '../ui/Icon';
import { openLightbox } from '../post/lightbox';
import type { ComposerImage } from './imageTypes';

interface Props {
  images: ComposerImage[];
  max: number;
  onPick: (files: File[]) => void;
  onRemove: (id: string) => void;
  onMove: (fromId: string, toId: string) => void;
  onRetry: (id: string) => void;
}

/**
 * 图片选择器。上传入口做成和缩略图同尺寸的浅灰圆角方块 + 描边图片图标
 * （主流客户端的做法：不会用彩色 emoji，尺寸和已选图片一致，视觉上连成一行）。
 * 图片项本身携带稳定 id 和上传状态，删除/重试不会依赖数组下标。
 *
 * 上传完成前不渲染真正的图片：早期用 blob: URL 做“本地预览”，但上传中 OSS
 * 还没有这张图，预览图加载失败就显示成破损图标。现在上传中只显示进度环，
 * 等服务端确认拿到 asset 后才渲染 <img> 并允许点击放大。
 */
export function ImagePicker({ images, max, onPick, onRemove, onMove, onRetry }: Props) {
  const full = images.length >= max;
  const [dragging, setDragging] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // 灯箱只装已完成的图片，避免把上传中的占位当成可浏览的图。
  const ready = images.filter((image) => image.status === 'ready' && mediaUrl(image.asset));
  // 宽高取 asset 自带值（OCR 降采样要靠真实宽高，兜底假尺寸会把竖图压变形）；
  // 拿不到时 imageSize 给 1200×800，长边不超 1440，OCR 会跳过缩放，不会形变。
  const gallery = ready.map((image) => ({ src: mediaUrl(image.asset) as string, ...imageSize(image.asset ?? {}) }));

  const pickDropped = (files: File[]) => {
    if (files.length) onPick(files);
    setDragging(false);
  };

  return (
    <div
      className={`img-picker${dragging ? ' dragging' : ''}`}
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        pickDropped(Array.from(event.dataTransfer.files).filter((file) => file.type.startsWith('image/')));
      }}
    >
      {images.map((a) => {
        // 上传完成却拿不到可显示地址（如 OSS 返回了内网 .local 域名），
        // 这张图既没法预览也没法提交，按失败处理让用户重试或移除。
        const failed = a.status === 'error' || (a.status === 'ready' && !mediaUrl(a.asset));
        const url = a.status === 'ready' ? mediaUrl(a.asset) : null;
        const busy = a.status === 'queued' || a.status === 'uploading';
        // 这张图在灯箱里的下标：只数已完成的图，跳过上传中的占位。
        const galleryIndex = url ? ready.findIndex((r) => r.id === a.id) : -1;
        return (
          <span
            className={`composer-img${failed ? ' failed' : ''}${dragOverId === a.id ? ' drag-over' : ''}`}
            key={a.id}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/x-xq-image-id', a.id);
              setDraggingId(a.id);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('text/x-xq-image-id')) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = 'move';
              if (draggingId && draggingId !== a.id) setDragOverId(a.id);
            }}
            onDrop={(event) => {
              const fromId = event.dataTransfer.getData('text/x-xq-image-id');
              if (!fromId) return;
              event.preventDefault();
              event.stopPropagation();
              onMove(fromId, a.id);
              setDraggingId(null);
              setDragOverId(null);
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDragOverId(null);
            }}
          >
            {url ? (
              <img
                src={url}
                alt=""
                title="点击放大查看"
                onClick={(event) => {
                  event.stopPropagation();
                  if (galleryIndex >= 0) openLightbox(gallery, galleryIndex);
                }}
              />
            ) : (
              <span className={`ph${failed ? ' err' : ''}`}>
                {busy ? (
                  <span
                    className="upload-ring"
                    style={{ ['--p' as string]: `${Math.round((a.progress ?? 0) * 100)}` }}
                  >
                    <span className="upload-ring-dot" />
                    <span className="upload-ring-text">
                      {a.status === 'queued' ? '等待' : `${Math.round((a.progress ?? 0) * 100)}%`}
                    </span>
                  </span>
                ) : failed ? (
                  '上传失败'
                ) : (
                  ''
                )}
              </span>
            )}
            {failed ? (
              <button className="img-retry" type="button" onClick={(event) => { event.stopPropagation(); onRetry(a.id); }} title="重试上传">
                重试
              </button>
            ) : null}
            <button
              type="button"
              className="img-del"
              title="移除"
              onClick={(event) => { event.stopPropagation(); onRemove(a.id); }}
            >
              <Icon name="close" size={11} />
            </button>
          </span>
        );
      })}

      {!full ? (
        <label className="img-add" title={`添加图片（最多 ${max} 张）`}>
          <span className="img-add-icon"><Icon name="image" size={22} /></span>
          <span className="img-add-label">添加图片</span>
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              if (files.length) onPick(files);
              e.target.value = '';
            }}
          />
        </label>
      ) : null}
      {dragging ? <span className="img-drop-hint">松开即可添加图片</span> : null}
    </div>
  );
}
