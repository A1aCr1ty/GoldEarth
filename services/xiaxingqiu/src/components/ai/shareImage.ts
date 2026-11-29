/**
 * AI 对话分享长图（App 的「分享长图」在 web 的落地）。
 *
 * App 用 view-shot 截 shareCard 出长图；web 这里直接在 canvas 上按同一张卡的结构
 * （品牌行 + 标题 + 消息区 + 免责声明）重绘成 PNG，再交给下载 / navigator.share。
 * 纯文本排版、不引外部图片，避免 canvas 跨域污染。
 */

export interface ShareImageMessage {
  role: string;
  content: string;
}

const WIDTH = 750;
const PADDING = 48;
const FONT_FAMILY = '"PingFang SC", "Microsoft YaHei", sans-serif';

/** 粗略去掉 markdown 记号——长图里只要可读的纯文本（App 的复制链路也走 markdownToPlainText）。 */
export function markdownToPlainText(text: string): string {
  return (text || '')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, '\n').trim())
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/^\s*\d+\.\s+/gm, '· ')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const ch of paragraph) {
      const next = line + ch;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

interface DrawnBlock {
  height: number;
  draw: (y: number) => void;
}

function buildBlocks(ctx: CanvasRenderingContext2D, title: string, messages: ShareImageMessage[]): DrawnBlock[] {
  const inner = WIDTH - PADDING * 2;
  const blocks: DrawnBlock[] = [];

  blocks.push({
    height: 72,
    draw: (y) => {
      ctx.fillStyle = '#ff5a5f';
      ctx.beginPath();
      ctx.arc(PADDING + 22, y + 30, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 24px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('AI', PADDING + 22, y + 31);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#1f2329';
      ctx.font = `700 32px ${FONT_FAMILY}`;
      ctx.fillText('虾星球', PADDING + 58, y + 31);
    },
  });

  if (title) {
    const lines = wrapLines(ctx, title, inner);
    blocks.push({
      height: lines.length * 44 + 16,
      draw: (y) => {
        ctx.fillStyle = '#1f2329';
        ctx.font = `700 36px ${FONT_FAMILY}`;
        ctx.textBaseline = 'top';
        lines.forEach((line, i) => ctx.fillText(line, PADDING, y + 8 + i * 44));
      },
    });
  }

  for (const message of messages) {
    const plain = markdownToPlainText(message.content);
    if (!plain) continue;
    const isUser = message.role === 'user';
    const label = isUser ? '提问' : '虾星球AI';
    const bodyLines = wrapLines(ctx, plain, inner);
    blocks.push({
      height: 46 + bodyLines.length * 40 + 26,
      draw: (y) => {
        ctx.fillStyle = isUser ? '#8a6d3b' : '#ff5a5f';
        ctx.font = `700 28px ${FONT_FAMILY}`;
        ctx.textBaseline = 'top';
        ctx.fillText(label, PADDING, y);
        ctx.fillStyle = '#3a3f47';
        ctx.font = `400 28px ${FONT_FAMILY}`;
        bodyLines.forEach((line, i) => ctx.fillText(line, PADDING, y + 46 + i * 40));
      },
    });
  }

  blocks.push({
    height: 64,
    draw: (y) => {
      ctx.fillStyle = '#9aa0a6';
      ctx.font = `400 24px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText('回答由AI生成，内容仅供参考。', PADDING, y + 8);
      ctx.fillText('来自虾星球 · AI 对话分享', PADDING, y + 38);
    },
  });

  return blocks;
}

/** 把一张 AI 对话分享卡渲染成长图 PNG。 */
export async function renderShareLongImage(title: string, messages: ShareImageMessage[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持图片生成');

  ctx.font = `400 28px ${FONT_FAMILY}`;
  const blocks = buildBlocks(ctx, title, messages);
  const contentHeight = blocks.reduce((sum, block) => sum + block.height, 0);
  canvas.height = PADDING * 2 + contentHeight + 40;

  // 先建高度再重排一遍：measureText 依赖的字体设置在 buildBlocks 内部，重跑保证布局一致
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ff5a5f';
  ctx.fillRect(0, 0, canvas.width, 10);
  let y = PADDING;
  for (const block of blocks) {
    block.draw(y);
    y += block.height;
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('长图生成失败'));
    }, 'image/png');
  });
}

/** 生成并保存长图：支持 Web Share 文件分享，否则直接下载。 */
export async function saveShareLongImage(title: string, messages: ShareImageMessage[]): Promise<'shared' | 'downloaded'> {
  const blob = await renderShareLongImage(title, messages);
  const file = new File([blob], '虾星球AI对话.png', { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean; share?: (data: unknown) => Promise<void> };
  if (nav.canShare && nav.share && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: title || 'AI 对话分享' });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}
