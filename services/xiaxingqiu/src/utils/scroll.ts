/**
 * 把元素平滑滚到视口中央，且只滚「详情内容」所在的滚动容器。
 *
 * 双栏阅读模式下详情渲染在 sticky 右栏（.reading-pane，自身 overflow-y:auto）里，
 * 左栏列表没有独立滚动容器、靠 window 滚动。原生 scrollIntoView 会按规范把元素在
 * 每一层可滚动祖先（含 window）里都滚到居中，视觉上就是左栏列表跟着晃——所以元素
 * 在 .reading-pane 内时只滚右栏自己；其余场景（单栏/独立页面）window 本来就是正确
 * 的滚动目标，保持原生行为。
 */
export function scrollCentered(el: HTMLElement): void {
  const pane = el.closest<HTMLElement>('.reading-pane');
  if (!pane) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const elTop = el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  pane.scrollTo({ top: pane.scrollTop + elTop - (pane.clientHeight - el.offsetHeight) / 2, behavior: 'smooth' });
}
