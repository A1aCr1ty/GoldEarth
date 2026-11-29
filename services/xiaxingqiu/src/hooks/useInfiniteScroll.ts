import { useEffect, useRef, type RefObject } from 'react';

/** 无限滚动：哨兵元素进入视口时触发回调。 */
export function useInfiniteScroll(
  ref: RefObject<HTMLElement | null>,
  onIntersect: () => void,
  rootMargin = '200px',
): void {
  // 回调经 ref 桥接：调用方普遍传内联箭头函数（每次渲染都是新引用），
  // 直接进依赖数组会让 IntersectionObserver 每次渲染都 disconnect + 重建。
  const onIntersectRef = useRef(onIntersect);
  useEffect(() => {
    onIntersectRef.current = onIntersect;
  });

  const stateRef = useRef<{ io: IntersectionObserver | null; el: Element | null; rootMargin: string | null }>({
    io: null,
    el: null,
    rootMargin: null,
  });

  // 哨兵可能晚于首次渲染才出现（帖子详情先渲染加载骨架，数据到了才渲染评论区），
  // 而 ref.current 的变化不触发重渲染，不能只在挂载时取一次。每次渲染核对目标，
  // 仅在元素从无到有/被替换或 rootMargin 变化时重建观察器。
  useEffect(() => {
    const el = ref.current;
    const state = stateRef.current;
    if (state.el === el && state.rootMargin === rootMargin) return;
    state.io?.disconnect();
    state.el = el;
    state.rootMargin = rootMargin;
    state.io = null;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onIntersectRef.current();
      },
      { rootMargin },
    );
    io.observe(el);
    state.io = io;
  });

  // 卸载时断开；同时清空状态，StrictMode 的「卸载-重挂」重跑上面的 effect 时能重新建立观察器。
  useEffect(() => () => {
    stateRef.current.io?.disconnect();
    stateRef.current = { io: null, el: null, rootMargin: null };
  }, []);
}
