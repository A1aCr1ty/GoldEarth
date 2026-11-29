import { useEffect, useRef } from 'react';
import { scrollCentered } from '../utils/scroll';

/**
 * 消息跳转的「定位评论」：目标渲染到 DOM 后（data-cid）滚动到视口并短暂高亮。
 * tick 传列表数据——目标可能在后续分页才出现，追加后会重试；同一 focusId 只闪一次。
 * 滚动用 scrollCentered：双栏下评论列表在 sticky 右栏里，原生 scrollIntoView 会连
 * window 一起滚（左栏列表跟着晃）。
 */
export function useCommentFocus(focusId: string | undefined, tick: unknown) {
  const focusedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!focusId || focusedRef.current === focusId) return undefined;
    const el = document.querySelector<HTMLElement>(`[data-cid="${CSS.escape(focusId)}"]`);
    if (!el) return undefined;
    focusedRef.current = focusId;
    scrollCentered(el);
    el.classList.add('focus-flash');
    const timer = window.setTimeout(() => el.classList.remove('focus-flash'), 2600);
    return () => window.clearTimeout(timer);
  }, [focusId, tick]);
}
