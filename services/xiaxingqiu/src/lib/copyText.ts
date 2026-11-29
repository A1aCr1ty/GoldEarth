/**
 * 复制文本到剪贴板：navigator.clipboard 优先，失败（非安全上下文、webview 无焦点等，
 * IAB/Electron 里 writeText 常被拒）降级到隐藏 textarea + execCommand('copy')。
 * 返回是否复制成功。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 降级到 execCommand */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
