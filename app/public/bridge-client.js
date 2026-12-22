(() => {
  if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === "function" && !window.__GOLDEARTH_FORCE_BRIDGE__) {
    return;
  }

  const STORAGE_KEY = "goldearth.iosBridge";
  const url = new URL(window.location.href);
  const urlToken = url.searchParams.get("token");
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    saved = null;
  }

  let baseUrl = (url.searchParams.get("bridge") || saved?.baseUrl || window.location.origin).replace(/\/+$/, "");
  let token = urlToken || saved?.token || "";
  if (token) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ baseUrl, token }));
    } catch {}
  }
  if (urlToken || url.searchParams.has("bridge")) {
    url.searchParams.delete("token");
    url.searchParams.delete("bridge");
    try {
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    } catch {}
  }

  const callbacks = new Map();
  const eventRegistrations = new Map();
  const activeEvents = new Set();
  let nextCallbackId = 1;
  let nextEventId = 1;
  let syncTimer = 0;
  let es = null;

  const bridgeState = {
    enabled: true,
    baseUrl,
    token,
    connected: false,
    hostConnected: false,
    configure(next) {
      const nextBase = String(next?.baseUrl || "").trim().replace(/\/+$/, "");
      const nextToken = String(next?.token || "").trim();
      if (!nextBase || !nextToken) throw new Error("服务地址和令牌不能为空");
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ baseUrl: nextBase, token: nextToken }));
      window.location.href = `${nextBase}/?token=${encodeURIComponent(nextToken)}#/home`;
    },
    async pair(serverUrl, code) {
      const normalized = String(serverUrl || "").trim().replace(/\/+$/, "");
      const target = /^https?:\/\//i.test(normalized) ? normalized : `http://${normalized}`;
      const res = await fetch(`${target}/api/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: String(code || "").trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.token) throw new Error(body.error || `配对失败（HTTP ${res.status}）`);
      this.configure({ baseUrl: target, token: body.token });
    },
  };
  window.__GOLDEARTH_BRIDGE__ = bridgeState;

  function emitStatus() {
    window.dispatchEvent(new CustomEvent("goldearth-bridge-status", {
      detail: { connected: bridgeState.connected, hostConnected: bridgeState.hostConnected, baseUrl: bridgeState.baseUrl },
    }));
  }

  async function requestJson(path, payload, timeoutMs = 180000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${bridgeState.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bridgeState.token}` },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({ ok: false, error: `响应格式错误（HTTP ${res.status}）` }));
      if (!res.ok && body.error) throw String(body.error);
      return body;
    } catch (error) {
      if (error && error.name === "AbortError") throw new Error("请求电脑端超时，请确认电脑与网络连接正常");
      if (error instanceof TypeError) throw new Error(`无法连接电脑端服务（${bridgeState.baseUrl}），请确认电脑和手机在同一 Wi-Fi 且桥接服务已启动`);
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function localUnlisten(event, eventId) {
    const entry = eventRegistrations.get(Number(eventId));
    if (entry) {
      eventRegistrations.delete(Number(eventId));
      const stillUsed = [...eventRegistrations.values()].some(item => item.event === event);
      if (!stillUsed) activeEvents.delete(event);
    }
    scheduleSync();
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: localUnlisten };

  window.__TAURI_INTERNALS__ = {
    callbacks,
    transformCallback(callback, once = false) {
      const id = nextCallbackId++;
      callbacks.set(id, (payload) => {
        if (once) callbacks.delete(id);
        return callback(payload);
      });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(Number(id));
    },
    runCallback(id, payload) {
      const cb = callbacks.get(Number(id));
      if (cb) return cb(payload);
    },
    convertFileSrc(filePath) {
      return `${bridgeState.baseUrl}/api/file?path=${encodeURIComponent(String(filePath))}&token=${encodeURIComponent(bridgeState.token)}`;
    },
    async invoke(cmd, args = {}) {
      if (cmd === "plugin:event|listen") {
        const event = String(args.event || "");
        const eventId = nextEventId++;
        const entry = { event, cbId: typeof args.handler === "number" ? args.handler : null, fn: typeof args.handler === "function" ? args.handler : null };
        if (entry.cbId === null && !entry.fn) throw new Error("事件回调参数无效");
        eventRegistrations.set(eventId, entry);
        activeEvents.add(event);
        scheduleSync();
        return eventId;
      }
      if (cmd === "plugin:event|unlisten") {
        localUnlisten(String(args.event || ""), Number(args.eventId));
        return null;
      }
      if (cmd === "plugin:shell|open") {
        window.open(String(args.path || ""), "_blank", "noopener,noreferrer");
        return null;
      }
      if (cmd === "open_reader") {
        window.open(String(args?.url || ""), "_blank", "noopener,noreferrer");
        return null;
      }
      if (cmd.startsWith("plugin:dialog|")) {
        throw new Error("手机端暂不支持电脑文件选择器，请在电脑上完成该操作");
      }
      if (["open_note_native", "open_storage_folder", "open_library_folder", "open_archify_category_folder", "file_search_reveal", "video_studio_open_output"].includes(cmd)) {
        throw new Error("该操作会打开电脑上的本地程序或文件夹，请在电脑端使用");
      }
      const result = await requestJson("/api/invoke", { cmd, args: args || {} }, 600000);
      if (result && result.ok === true) return result.data;
      throw String(result?.error || "电脑端命令执行失败");
    },
  };
  window.isTauri = true;

  function scheduleSync() {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(syncSubscriptions, 25);
  }

  async function syncSubscriptions() {
    try {
      await requestJson("/api/subscriptions", { clientId, events: [...activeEvents] }, 15000);
    } catch {}
  }

  const clientId = (window.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/-/g, "");

  function connectEvents() {
    if (es) es.close();
    const source = new EventSource(`${bridgeState.baseUrl}/api/events?token=${encodeURIComponent(bridgeState.token)}&clientId=${encodeURIComponent(clientId)}`);
    es = source;
    source.onopen = () => {
      bridgeState.connected = true;
      emitStatus();
      void syncSubscriptions();
      void refreshHealth();
    };
    source.onerror = () => {
      bridgeState.connected = false;
      emitStatus();
    };
    source.onmessage = (msg) => {
      let data;
      try { data = JSON.parse(msg.data); } catch { return; }
      if (data.type === "status") {
        bridgeState.hostConnected = Boolean(data.hostConnected);
        emitStatus();
      } else if (data.type === "event") {
        for (const [id, entry] of [...eventRegistrations.entries()]) {
          if (entry.event !== data.event) continue;
          const payload = { event: entry.event, id, payload: data.payload };
          if (entry.cbId !== null) {
            const cb = callbacks.get(entry.cbId);
            if (cb) cb(payload);
          } else if (entry.fn) {
            entry.fn(payload);
          }
        }
      }
    };
  }

  async function refreshHealth() {
    try {
      const res = await fetch(`${bridgeState.baseUrl}/health`, { cache: "no-store" });
      const body = await res.json();
      bridgeState.hostConnected = Boolean(body.hostConnected);
    } catch {
      bridgeState.connected = false;
      bridgeState.hostConnected = false;
    }
    emitStatus();
  }

  connectEvents();
  void refreshHealth();
  window.setInterval(refreshHealth, 30000);
})();
