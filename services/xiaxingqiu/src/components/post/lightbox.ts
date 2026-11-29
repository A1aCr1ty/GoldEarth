import PhotoSwipe from 'photoswipe';
import 'photoswipe/dist/photoswipe.css';
import { recognizeText } from '../../ocr/paddle';
import type { OcrStage } from '../../ocr/types';

interface Item {
  src: string;
  /** 占位小图：PhotoSwipe 先用它秒开（网格里已经加载过，通常直接命中内存缓存），
   *  原图下载完再替换。不传则一直等原图。 */
  msrc?: string;
  width: number;
  height: number;
}

let instance: PhotoSwipe | null = null;
let ocrSheet: HTMLElement | null = null;
// 每次识别运行一个令牌，切图/关闭会自增，用来丢弃过期的识别回调
let ocrRunToken = 0;

// 放大镜透镜共用 path（圆+手柄，与 PhotoSwipe 官方 zoom 图标一致，风格不跑偏）。
// 自定义横/竖条类名 pswp__zbar-*，避开官方 pswp__zoom-icn-bar-*（后者会随 pswp--zoomed-in
// 状态自动隐藏竖条），保证 + 永远是 +、− 永远是 −。
const ZOOM_LENS = 'M17.426 19.926a6 6 0 1 1 1.5-1.5L23 22.5 21.5 24l-4.074-4.074z';
const BAR_H = '<path fill="currentColor" class="pswp__zbar-h" d="M11 16v-2h6v2z"/>';
const BAR_V = '<path fill="currentColor" class="pswp__zbar-v" d="M13 12h2v6h-2z"/>';

/**
 * 打开图片灯箱。上游图片常常拿不到真实尺寸（列表里就是缩略图），
 * PhotoSwipe v5 会在图片加载完成后按实际尺寸自行修正，所以这里给兜底尺寸即可。
 * opts.ocr = false 时不注册「提取文字」按钮（头像这类没有文字可提取的图用）。
 */
export function openLightbox(items: Item[], index: number, opts?: { ocr?: boolean }): void {
  if (!items.length) return;
  instance?.destroy();
  instance = new PhotoSwipe({
    dataSource: items,
    index: Math.max(0, Math.min(index, items.length - 1)),
    showHideAnimationType: 'zoom',
    bgOpacity: 0.92,
    // 点击图片只缩放，不要“缩不了就关灯箱”：小图在窗口里 1:1 放得下时
    // （zoomLevels.initial === secondary）PhotoSwipe 默认的 zoom-or-close 会走
    // close 分支，配上 zoom 开场动画，看起来就是“点一下图片，缩小然后关了”。
    // 关闭仍可点空白背景、✕ 或 Esc。
    imageClickAction: 'zoom',
    // 隐藏默认 toggle 缩放按钮，改用连续缩放的 +/− 两个按钮；
    // 双击/滚轮/捏合等手势缩放不受影响（UIElement 在 options[name]===false 时跳过创建）。
    zoom: false,
  });

  const pswp = instance;

  // uiRegister 在 PhotoSwipe 内部 UI 初始化阶段触发，此时 pswp.ui 已就绪；
  // 在这里注册自定义按钮，会被一并排序、创建。
  //
  // order 注意：顶栏里预加载指示器（.pswp__preloader，order 7）带 margin-right:auto，
  // 是左右分组的分界线——排在它前面的元素会被顶到最左。所以自定义按钮一律取
  // > 7 且 < close(20) 的值，才能和缩放/关闭一起靠右排列。
  pswp.on('uiRegister', () => {
    const ui = pswp.ui!;
    if (!ui) return;

    // —— 缩小 − ——
    ui.registerElement({
      name: 'zoomOut',
      order: 11,
      isButton: true,
      appendTo: 'bar',
      title: '缩小',
      html: { isCustomSVG: true, inner: `<path d="${ZOOM_LENS}" id="pswp-icn-zout"/>${BAR_H}`, outlineID: 'pswp-icn-zout' },
      onInit: (el) => {
        const update = () => {
          const s = pswp.currSlide;
          if (s) (el as HTMLButtonElement).disabled = s.currZoomLevel <= s.zoomLevels.min * 1.001;
        };
        update();
        pswp.on('zoomPanUpdate', update);
        pswp.on('change', update);
      },
      onClick: () => {
        const s = pswp.currSlide;
        if (!s) return;
        const target = Math.max(s.zoomLevels.min, s.currZoomLevel / 1.5);
        pswp.zoomTo(target, viewCenter(pswp), 300);
      },
    });

    // —— 放大 + ——
    ui.registerElement({
      name: 'zoomIn',
      order: 12,
      isButton: true,
      appendTo: 'bar',
      title: '放大',
      html: { isCustomSVG: true, inner: `<path d="${ZOOM_LENS}" id="pswp-icn-zin"/>${BAR_H}${BAR_V}`, outlineID: 'pswp-icn-zin' },
      onInit: (el) => {
        const update = () => {
          const s = pswp.currSlide;
          if (s) (el as HTMLButtonElement).disabled = s.currZoomLevel >= s.zoomLevels.max * 0.999;
        };
        update();
        pswp.on('zoomPanUpdate', update);
        pswp.on('change', update);
      },
      onClick: () => {
        const s = pswp.currSlide;
        if (!s) return;
        const target = Math.min(s.zoomLevels.max, s.currZoomLevel * 1.5);
        pswp.zoomTo(target, viewCenter(pswp), 300);
      },
    });

    // —— 提取文字（OCR）——
    if (opts?.ocr !== false) {
      ui.registerElement({
        name: 'ocr',
        order: 13,
        isButton: true,
        appendTo: 'bar',
        title: '提取文字',
        html: '<span class="pswp__ocr-label">提取文字</span>',
        onClick: () => runOcr(pswp, items),
      });
    }
  });

  // 切换图片：关掉 OCR 抽屉、重置按钮，避免上一张的识别结果挂在新图上。
  pswp.on('change', () => {
    ocrRunToken += 1;
    closeOcrSheet();
    resetOcrButton(pswp);
  });

  pswp.on('destroy', () => {
    ocrRunToken += 1;
    closeOcrSheet();
    instance = null;
  });

  pswp.init();
}

function viewCenter(pswp: PhotoSwipe): { x: number; y: number } {
  return { x: pswp.viewportSize.x / 2, y: pswp.viewportSize.y / 2 };
}

function resetOcrButton(pswp: PhotoSwipe) {
  const btn = pswp.element?.querySelector<HTMLButtonElement>('.pswp__button--ocr');
  if (!btn) return;
  btn.disabled = false;
  const label = btn.querySelector('.pswp__ocr-label');
  if (label) label.textContent = '提取文字';
}

type OcrState =
  | { kind: 'loading' }
  | { kind: 'done'; text: string }
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

function runOcr(pswp: PhotoSwipe, items: Item[]) {
  const idx = pswp.currIndex;
  const src = items[idx]?.src;
  if (!src) return;

  // 识别是异步的，期间用户可能切图/关灯箱。用令牌标记本次运行，回调先校验令牌，
  // 避免上一张的结果或错误画到新图上（切图与关闭都会让令牌自增）。
  const token = ++ocrRunToken;

  const btn = pswp.element?.querySelector<HTMLButtonElement>('.pswp__button--ocr');
  if (btn) {
    btn.disabled = true;
    const label = btn.querySelector('.pswp__ocr-label');
    if (label) label.textContent = '识别中…';
  }

  showOcrSheet(pswp, { kind: 'loading' });
  if (token !== ocrRunToken) return;

  const item = items[idx];
  recognizeText(src, {
    width: item?.width,
    height: item?.height,
    onStage: (stage) => {
      if (token !== ocrRunToken) return;
      setOcrLoadingText(pswp, stage);
    },
  })
    .then(({ text }) => {
      if (token !== ocrRunToken) return;
      showOcrSheet(pswp, text ? { kind: 'done', text } : { kind: 'empty' });
    })
    .catch((e: unknown) => {
      if (token !== ocrRunToken) return;
      const message = e instanceof Error ? e.message : '识别失败';
      showOcrSheet(pswp, { kind: 'error', message });
    })
    .finally(() => {
      if (token === ocrRunToken) resetOcrButton(pswp);
    });
}

/** 按产线阶段更新 loading 文案：弱网下模型下载要好几分钟，得让用户知道在干嘛。 */
function setOcrLoadingText(pswp: PhotoSwipe, stage: OcrStage): void {
  const el = pswp.element?.querySelector<HTMLElement>('.pswp__ocr-loading-text');
  if (!el) return;
  el.textContent =
    stage === 'image'
      ? '正在获取图片…'
      : stage === 'engine'
        ? '正在下载识别引擎（首次较慢，请稍候）…'
        : '正在识别文字…';
}

function showOcrSheet(pswp: PhotoSwipe, state: OcrState) {
  closeOcrSheet();
  const root = pswp.element;
  if (!root) return;
  const sheet = document.createElement('div');
  sheet.className = 'pswp__ocr-sheet';
  sheet.innerHTML = renderSheet(state);
  root.appendChild(sheet);
  ocrSheet = sheet;

  sheet.querySelector<HTMLButtonElement>('.pswp__ocr-close')?.addEventListener('click', closeOcrSheet);
  sheet.querySelector<HTMLButtonElement>('.pswp__ocr-copy')?.addEventListener('click', () => {
    if (state.kind === 'done') void copyText(state.text);
  });
  enableSheetWheel(sheet);
}

/**
 * PhotoSwipe 在根节点（pswp.element）上以 passive:false 注册了 wheel 监听，
 * 进 handler 就无条件 preventDefault——抽屉是它的子节点，滚轮事件冒泡到
 * .pswp__ocr-body 之前就被吞了，所以结果框有滚动条却滚不动。
 * 在抽屉上截断冒泡即可：浏览器照常滚动抽屉内容，PhotoSwipe 收不到事件
 * 也不会因此缩放图片。已滚到头/尾时放行，保留 ctrl+滚轮缩放图片。
 */
function enableSheetWheel(sheet: HTMLElement): void {
  sheet.addEventListener(
    'wheel',
    (e) => {
      const body = sheet.querySelector<HTMLElement>('.pswp__ocr-body');
      if (!body) return;
      const reached = e.deltaY < 0 ? body.scrollTop <= 0 : body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
      if (reached) return;
      e.stopPropagation();
    },
    { passive: true },
  );
}

function closeOcrSheet() {
  if (ocrSheet) {
    ocrSheet.remove();
    ocrSheet = null;
  }
}

function renderSheet(state: OcrState): string {
  const head =
    '<div class="pswp__ocr-head"><span class="pswp__ocr-title">识别结果</span>' +
    '<button class="pswp__ocr-close" aria-label="关闭">✕</button></div>';
  if (state.kind === 'loading')
    return `${head}<div class="pswp__ocr-body pswp__ocr-loading"><span class="pswp__spin"></span><span class="pswp__ocr-loading-text">正在识别文字…</span></div>`;
  if (state.kind === 'empty')
    return `${head}<div class="pswp__ocr-body pswp__ocr-hint">这张图里没有识别到文字</div>`;
  if (state.kind === 'error')
    return `${head}<div class="pswp__ocr-body pswp__ocr-hint">${escapeHtml(state.message)}<br/>可放大后重试</div>`;
  const count = state.text.length;
  return (
    `${head}<div class="pswp__ocr-body">${escapeHtml(state.text)}</div>` +
    `<div class="pswp__ocr-foot"><span class="pswp__ocr-count">${count} 字</span>` +
    `<button class="pswp__ocr-copy">复制</button></div>`
  );
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function copyText(text: string): Promise<void> {
  const copyBtn = ocrSheet?.querySelector<HTMLButtonElement>('.pswp__ocr-copy');
  const setLabel = (t: string) => {
    if (copyBtn) copyBtn.textContent = t;
  };
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 非安全上下文（HTTP）下 clipboard API 不可用，降级到隐藏 textarea + execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      try {
        document.execCommand('copy');
      } catch {
        ta.remove();
        setLabel('复制失败');
        setTimeout(() => setLabel('复制'), 1500);
        return;
      }
      ta.remove();
    } catch {
      setLabel('复制失败');
      setTimeout(() => setLabel('复制'), 1500);
      return;
    }
  }
  setLabel('✓ 已复制');
  setTimeout(() => setLabel('复制'), 1500);
}
