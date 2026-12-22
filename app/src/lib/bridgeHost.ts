import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";

const DEFAULT_BRIDGE_ORIGIN = "http://127.0.0.1:17890";

declare global {
  interface Window {
    __GOLDEARTH_BRIDGE__?: unknown;
  }
}

type BridgeHostEnvelope =
  | { type: "ready"; events?: string[] }
  | { type: "sync-events"; events: string[] }
  | { type: "invoke"; requestId: string; cmd: string; args: Record<string, unknown> };

function bridgeOrigin(): string {
  const configured = localStorage.getItem("goldearth.bridgeHostOrigin")?.trim();
  return (configured || import.meta.env.VITE_BRIDGE_HOST_URL || DEFAULT_BRIDGE_ORIGIN).replace(/\/+$/, "");
}

export function startBridgeHost(): () => void {
  if (!isTauri() || window.__GOLDEARTH_BRIDGE__) return () => {};

  let stopped = false;
  let source: EventSource | null = null;
  let retryTimer = 0;
  let token = "";
  let base = bridgeOrigin();
  const subscriptions = new Map<string, { active: boolean; unlisten?: UnlistenFn }>();

  const syncEvents = (events: string[]) => {
    const wanted = new Set(events);
    for (const [event, state] of subscriptions) {
      if (!wanted.has(event)) {
        state.active = false;
        state.unlisten?.();
        subscriptions.delete(event);
      }
    }
    for (const event of wanted) {
      if (subscriptions.has(event)) continue;
      const entry: { active: boolean; unlisten?: UnlistenFn } = { active: true };
      subscriptions.set(event, entry);
      void listen<unknown>(event, (e) => {
        if (!entry.active) return;
        void fetch(`${base}/__host/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event, payload: e.payload }),
        }).catch(() => {});
      }).then((unlisten) => {
        if (!entry.active) {
          unlisten();
          return;
        }
        entry.unlisten = unlisten;
      }).catch((error) => {
        console.warn(`[bridge] 订阅事件失败: ${event}`, error);
        subscriptions.delete(event);
      });
    }
  };

  const runInvoke = async (msg: Extract<BridgeHostEnvelope, { type: "invoke" }>) => {
    let result: { ok: true; data: unknown } | { ok: false; error: string };
    try {
      const data = await invoke(msg.cmd, msg.args ?? {});
      result = { ok: true, data: data ?? null };
    } catch (error) {
      const detail = error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message)
        : String(error);
      result = { ok: false, error: detail || "桌面端命令执行失败" };
    }
    try {
      await fetch(`${base}/__host/response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: msg.requestId, result }),
      });
    } catch (error) {
      console.warn("[bridge] 回传结果失败", error);
    }
  };

  const connect = async () => {
    if (stopped) return;
    try {
      const response = await fetch(`${base}/__host/config`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const config = (await response.json()) as { token?: string };
      if (!config.token || stopped) return;
      token = config.token;
      source?.close();
      source = new EventSource(`${base}/__host/stream?token=${encodeURIComponent(token)}`);
      source.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as BridgeHostEnvelope;
          if (msg.type === "invoke") void runInvoke(msg);
          else if (msg.type === "sync-events" || msg.type === "ready") syncEvents(msg.events ?? []);
        } catch (error) {
          console.warn("[bridge] 消息解析失败", error);
        }
      };
      source.onerror = () => {
        if (!stopped) console.info("[bridge] 桥接事件流重连中…");
      };
    } catch {
      if (!stopped) retryTimer = window.setTimeout(connect, 5000);
    }
  };

  void connect();

  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    source?.close();
    for (const [, state] of subscriptions) {
      state.active = false;
      state.unlisten?.();
    }
    subscriptions.clear();
    void fetch(`${base}/__host/disconnect`, { method: "POST", keepalive: true }).catch(() => {});
  };
}
