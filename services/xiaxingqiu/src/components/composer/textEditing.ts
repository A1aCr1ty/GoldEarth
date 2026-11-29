/**
 * 受控输入框的光标级编辑工具。
 *
 * 提及插入和表情插入都需要「在光标处插入、删掉光标前一个字、然后把光标放回去」。
 * 这些操作必须在 DOM 上读 selectionStart，而值又由 React 受控，所以顺序很关键：
 * 先算好新值和目标光标 → setValue → 等 React 写回 DOM 之后再 setSelectionRange。
 */

export type TextInput = HTMLTextAreaElement | HTMLInputElement;

/** 在光标（或选区）处插入文本，返回新文本与插入后的光标位置。 */
export function spliceAtCaret(
  el: TextInput | null,
  value: string,
  insert: string,
): { text: string; caret: number } {
  const start = el?.selectionStart ?? value.length;
  const end = el?.selectionEnd ?? value.length;
  return { text: value.slice(0, start) + insert + value.slice(end), caret: start + insert.length };
}

/**
 * Intl.Segmenter 的最小声明。
 *
 * 项目的 tsconfig lib 里没有 ES2022.Intl，而字素簇切分只有它可靠。与其为了一个
 * 辅助函数抬高整个项目的 lib 目标，不如在这里声明用得到的那一点形状，并在运行时做能力检测。
 */
interface GraphemeSegmenter {
  segment(input: string): Iterable<{ index: number }>;
}
type SegmenterCtor = new (locales?: unknown, options?: { granularity: string }) => GraphemeSegmenter;

let segmenter: GraphemeSegmenter | null | undefined;

function getSegmenter(): GraphemeSegmenter | null {
  if (segmenter === undefined) {
    const ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
    segmenter = ctor ? new ctor(undefined, { granularity: 'grapheme' }) : null;
  }
  return segmenter;
}

/**
 * 光标前一个**字素簇**的起点。
 *
 * 表情必须按字素簇删：😀 是 2 个 UTF-16 单元，👨‍👩‍👧 是 5 个码点，
 * ❤️ 带变体选择符是 2 个码点。按 code unit 删会留下半个代理对（乱码），
 * 按码点删会把带 ZWJ 的组合表情拆散。App 的 deleteBackward / findPreviousClusterStart
 * 加上 isTrailingEmojiModifier（ZWJ / VS15 / VS16 / 肤色修饰符 / 键帽）就是在做这件事。
 */
function previousGraphemeStart(value: string, index: number): number {
  const before = value.slice(0, index);
  if (!before) return 0;
  const seg = getSegmenter();
  if (seg) {
    let last = 0;
    for (const part of seg.segment(before)) last = part.index;
    return last;
  }
  // 没有 Intl.Segmenter 时退化成按码点删一个
  const points = Array.from(before);
  points.pop();
  return points.join('').length;
}

/** 删除光标前一个字素簇（有选区则删选区），返回新文本与光标位置。 */
export function deleteBeforeCaret(
  el: TextInput | null,
  value: string,
): { text: string; caret: number } {
  const end = el?.selectionStart ?? value.length;
  const selEnd = el?.selectionEnd ?? end;
  if (selEnd !== end) {
    // 有选区就只删选区，与原生 Backspace 一致
    return { text: value.slice(0, end) + value.slice(selEnd), caret: end };
  }
  if (end <= 0) return { text: value, caret: 0 };
  const start = previousGraphemeStart(value, end);
  return { text: value.slice(0, start) + value.slice(end), caret: start };
}

/**
 * 把光标放回指定位置。
 *
 * 必须放进 requestAnimationFrame：setValue 之后 React 还没把新值写进 DOM，
 * 立刻 setSelectionRange 会被随后的渲染重置掉光标。
 */
export function restoreCaret(el: TextInput | null, caret: number): void {
  requestAnimationFrame(() => {
    if (!el) return;
    el.focus();
    el.setSelectionRange(caret, caret);
  });
}
