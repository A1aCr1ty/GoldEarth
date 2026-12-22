import React from "react";
import ReactDOM from "react-dom/client";
import "@mantine/core/styles.layer.css";
import { DesignProvider } from "@/components/layout/DesignProvider";
import App from "./App";
import "./index.css";
import { applyUiScale, computeUiScale } from "@/lib/uiScale";
import { applyAppearance, installSystemThemeWatcher, readCachedAppearance } from "@/lib/appearance";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { detectMobileShell } from "@/lib/mobile";

// 外观先用上次的缓存渲染（选了深色就不会先闪一下白），随后 AppShell 会用 settings.json 校正
applyAppearance(readCachedAppearance());
installSystemThemeWatcher();
const initialMobile = detectMobileShell({
  width: window.innerWidth,
  coarsePointer: window.matchMedia?.("(pointer: coarse)").matches ?? false,
  userAgent: window.navigator.userAgent,
  platform: window.navigator.platform,
  maxTouchPoints: window.navigator.maxTouchPoints,
  search: window.location.search,
  preference: (() => { try { return localStorage.getItem("goldearth.mobileLayout"); } catch { return null; } })(),
});
applyUiScale(initialMobile ? 1 : computeUiScale(window.innerWidth, window.innerHeight));

// 事件回调里抛的错、未处理的 Promise 拒绝不会让整棵树消失，
// 但会静悄悄地丢掉信息。只记到控制台，不用它们去覆盖界面。
window.addEventListener("error", (e) => {
  console.error("[GoldEarth] 未捕获错误", e.error ?? e.message);
});
window.addEventListener("unhandledrejection", (e) => {
  console.error("[GoldEarth] 未处理的 Promise 拒绝", (e as PromiseRejectionEvent).reason);
});

// 渲染期的异常必须兜住：一旦漏出去 React 会卸载整棵树，
// 窗口就成了一片空白，既看不到提示也刷新不出来。
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DesignProvider>
      <ErrorBoundary><App /></ErrorBoundary>
    </DesignProvider>
  </React.StrictMode>
);
