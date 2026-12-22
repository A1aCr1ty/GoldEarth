import { PlainButton } from "@/components/ui/fields";
import { useEffect } from "react";
import "./workspace.css";
import { Outlet } from "react-router-dom";
import { Sidebar } from "@/components/layout/Sidebar";
import { useUiScale } from "@/lib/uiScale";
import { normalizeAppearance, setAppearance } from "@/lib/appearance";
import { tauri } from "@/lib/tauri";
import { MusicPlayer } from "@/components/music/MusicPlayer";
import { StrategyReviewMonitor } from "@/components/stock/StrategyReviewMonitor";
export function AppShell() {
  // 整个界面跟着窗口大小缩放
  useUiScale();
  // 外观以 settings.json 为准：首帧先用本地缓存顶上，拿到设置再校正一次
  useEffect(() => {
    void tauri
      .getSettings()
      .then((s) =>
        setAppearance(
          normalizeAppearance({
            theme: s.theme,
            accent: s.accent,
            font: s.font,
            fontZh: s.fontZh,
            fontEn: s.fontEn,
            fontScale: s.fontScale,
          })
        )
      )
      .catch(() => {
        // 读不到设置就用缓存/默认值，不影响使用
      });
  }, []);
  return (
    <div className="workspace flex h-screen w-screen overflow-hidden bg-background text-foreground">
      {/* 侧栏跟着窗口缩，宽度还能拖动、折叠成图标栏，见 Sidebar */}
      <PlainButton onClick={() => document.getElementById("workspace-content")?.focus()} className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-card focus:p-3">跳到正文</PlainButton>
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <main tabIndex={-1} id="workspace-content" className="workspace-content min-h-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
      <MusicPlayer />
      <StrategyReviewMonitor />
      </div>
    </div>
  );
}
