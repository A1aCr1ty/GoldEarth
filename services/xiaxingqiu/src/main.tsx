import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { queryClient } from './api/queryClient';
import { AuthProvider } from './hooks/useAuth';
import { ToastProvider } from './hooks/useToast';
import { ThemeProvider } from './hooks/useTheme';
import { LayoutSettingsProvider } from './hooks/useLayoutSettings';
import './styles/app.css';
import './styles/shell.css';
import './styles/ui.css';
import './styles/components.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root 未找到');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <ThemeProvider>
              <LayoutSettingsProvider>
                <ErrorBoundary>
                  <App />
                </ErrorBoundary>
              </LayoutSettingsProvider>
            </ThemeProvider>
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

// 图片缓存 Service Worker 已退役（2026-11-27）。
//
// 它原本按「去掉签名参数的稳定 URL」缓存跨域 OSS 图片，解决签名轮换导致浏览器
// HTTP 缓存键失效的问题。但页面为了 OCR 的 SharedArrayBuffer 开着
// COEP: credentialless，而 SW 从 Cache Storage 取出的跨域 opaque 响应拿不到
// credentialless 豁免，浏览器会把整条请求判失败——表现为首次打开正常、刷新后
// 已缓存的图片全部 net::ERR_FAILED（且 opaque 响应 body 不可读，没法重新包装）。
//
// 现在改由上游三档图（thumbnail_url / detail_url / original_url，见 normalize.ts）
// + 浏览器 HTTP 缓存承担：签名按 5 分钟时间桶签发，同一窗口内 URL 不变，缓存可用。
// 这里保留一段一次性清理，把老客户端上已安装的 SW 和缓存桶删掉——不清理的话
// 老 SW 会一直控制页面、继续返回被 COEP 拒掉的那批缓存。
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void (async () => {
      // 当前这次加载还被老 SW 控制着：注销只在下次导航生效，本次的图仍可能被旧缓存
      // 拦掉。清理完自动重载一次（每个会话只做一次），避免用户看到一屏裂图。
      const wasControlled = !!navigator.serviceWorker.controller;
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          regs.filter((r) => r.scope === location.origin + '/').map((r) => r.unregister()),
        );
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith('xxq-img-')).map((k) => caches.delete(k)));
      } catch (err) {
        console.warn('清理图片缓存 Service Worker 失败：', err);
        return;
      }
      if (wasControlled && !sessionStorage.getItem('xxq-sw-cleaned')) {
        sessionStorage.setItem('xxq-sw-cleaned', '1');
        location.reload();
      }
    })();
  });
}
