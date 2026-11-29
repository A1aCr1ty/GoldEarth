import { detailUrl, imageSize, mediaUrl, thumbUrl } from '../../api/normalize';
import type { Raw } from '../../api/types';
import { openLightbox } from './lightbox';

interface Props {
  images: Raw[];
  variant?: 'card' | 'detail' | 'comment';
}

/**
 * 图片网格：点击打开 PhotoSwipe 灯箱（同容器内左右滑动切换）。
 *
 * 三档取图（见 normalize 的 thumbUrl / detailUrl）：
 *   多图网格 / 评论 → w_720 缩略图；单图卡片、详情页 → w_1200 大图；
 *   灯箱 → 原图，并用网格那张小图当 msrc 占位，点开立刻有画面再换成原图。
 */
export function PostImages({ images, variant = 'card' }: Props) {
  const gridUrl = (item: Raw) =>
    variant === 'comment' || (variant === 'card' && images.length > 1)
      ? thumbUrl(item)
      : detailUrl(item);

  // 网格与灯箱共用同一组下标：过滤掉没图的资源后仍要对齐，否则点第 2 张会打开第 3 张。
  const items = images
    .map((item) => ({ item, grid: gridUrl(item), full: mediaUrl(item) }))
    .filter((x): x is { item: Raw; grid: string; full: string | null } => !!x.grid);
  if (!items.length) return null;

  const cls = variant === 'detail' ? 'd-imgs' : variant === 'comment' ? 'c-imgs' : 'imgs';
  const single = variant === 'detail' && items.length === 1 ? ' single' : '';
  const one = variant === 'card' && items.length === 1 ? ' one' : '';

  const onOpen = (index: number) => {
    openLightbox(
      items.map(({ item, grid, full }) => {
        const src = full || grid;
        return {
          src,
          // 只有和原图不是同一张时才值得当占位图（窄图三档会退回同一个 URL）
          msrc: grid === src ? undefined : grid,
          ...imageSize(item || {}),
        };
      }),
      index,
    );
  };

  return (
    <div className={cls + single + one}>
      {items.map(({ grid, full }, i) => (
        <img
          key={grid}
          src={grid}
          loading="lazy"
          alt=""
          onClick={(e) => {
            e.stopPropagation();
            onOpen(i);
          }}
          onError={(e) => {
            const el = e.currentTarget as HTMLImageElement;
            // 转码失败（上游改了策略/该图不支持 webp）就退回原图，别让图直接消失。
            // 只退一次，防止两个 URL 都不通时来回抖。
            if (full && el.dataset.fallback !== '1' && el.src !== full) {
              el.dataset.fallback = '1';
              el.src = full;
              return;
            }
            el.style.display = 'none';
          }}
        />
      ))}
    </div>
  );
}
