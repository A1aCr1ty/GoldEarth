import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Cpu, Play, RefreshCw, Square } from "lucide-react";
import { tauri } from "@/lib/tauri";
import type { LocalModelOverview } from "@/types";

const STATE_LABEL: Record<string, string> = {
  ready: "已就绪",
  stopped: "未运行",
  starting: "启动中",
  unknown: "状态未知",
};

function formatBytes(bytes?: number) {
  if (!bytes) return null;
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

function formatContext(tokens?: number) {
  if (!tokens) return null;
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K 上下文` : `${tokens} tokens`;
}

/**
 * 本地模型服务面板：看 Strata 装了什么模型、哪些运行配置，
 * 并能一键启动 / 停止。启动出来的实例归 App 所有，App 退出时跟着停。
 */
export default function LocalModelPanel({
  overview,
  onRefresh,
}: {
  overview: LocalModelOverview | null;
  onRefresh: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const profiles = overview?.profiles ?? [];
  const running = profiles.find((p) => p.state === "ready" || p.state === "starting") ?? null;

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function start(profile: string) {
    setBusy(profile);
    setError(null);
    setMessage(`正在启动「${profile}」…模型要整个加载进内存/显存，首次可能要几分钟。`);
    try {
      const info = await tauri.localModelStart(profile);
      setMessage(
        `「${info.id}」已启动${info.servedModel ? `，正在服务 ${info.servedModel}` : ""}（${info.baseUrl}）。`,
      );
      await onRefresh();
    } catch (e) {
      setError(String(e));
      setMessage(null);
    } finally {
      setBusy(null);
    }
  }

  async function stop(profile: string) {
    setBusy(profile);
    setError(null);
    setMessage(`正在停止「${profile}」…`);
    try {
      await tauri.localModelStop(profile);
      setMessage(`「${profile}」已停止。`);
      await onRefresh();
    } catch (e) {
      setError(String(e));
      setMessage(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Cpu className="h-4 w-4" /> 本地模型（Strata）
          </CardTitle>
          <CardDescription>
            选一个运行配置点「启动」，模型服务由 App 拉起并等它就绪；App 退出时自动停掉。
          </CardDescription>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={refreshing || busy !== null}>
          <RefreshCw className="h-4 w-4" /> 刷新
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {overview === null && <p className="text-xs text-muted-foreground">正在读取本地模型信息…</p>}

        {overview && !overview.cliFound && (
          <p className="text-xs text-destructive">
            {overview.error ?? "未找到 Strata 命令行（strata）。请先安装 Strata。"}
          </p>
        )}

        {overview?.cliFound && (
          <>
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">
                {overview.version ?? "Strata"} · {overview.models.length} 个模型 · {profiles.length} 个运行配置
              </p>
              {overview.models.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">{m.displayName || m.name || m.id}</span>
                  {m.baseModel && <Badge variant="secondary">{m.baseModel}</Badge>}
                  {formatBytes(m.customBytes) && <span className="text-muted-foreground">{formatBytes(m.customBytes)}</span>}
                  {m.componentStatus && m.componentStatus !== "present" && (
                    <Badge variant="destructive">文件缺失{m.missing.length ? `：${m.missing.join("、")}` : ""}</Badge>
                  )}
                </div>
              ))}
              {overview.models.length === 0 && (
                <p className="text-xs text-muted-foreground">Strata 里还没有装模型。</p>
              )}
            </div>

            <div className="space-y-2">
              {profiles.map((p) => {
                const isRunning = p.state === "ready" || p.state === "starting";
                const label = STATE_LABEL[p.state] ?? p.state;
                return (
                  <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{p.id}</span>
                        <Badge variant={p.state === "ready" ? "default" : p.state === "stopped" ? "secondary" : "outline"}>
                          {label}
                        </Badge>
                        {formatContext(p.maxContext) && (
                          <span className="text-xs text-muted-foreground">{formatContext(p.maxContext)}</span>
                        )}
                      </div>
                      <p className="break-all text-xs text-muted-foreground">
                        {p.servedModel ?? p.modelName ?? "未知模型"} · {p.apiUrl ?? p.baseUrl}
                      </p>
                      {p.error && <p className="text-xs text-destructive">{p.error}</p>}
                    </div>
                    {isRunning ? (
                      <Button size="sm" variant="outline" onClick={() => void stop(p.id)} disabled={busy !== null}>
                        <Square className="h-4 w-4" /> {busy === p.id ? "停止中…" : "停止"}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => void start(p.id)}
                        disabled={busy !== null || (running !== null && running.id !== p.id)}
                        title={running ? "同一时间只能跑一个配置，先停掉正在运行的再换" : undefined}
                      >
                        <Play className="h-4 w-4" /> {busy === p.id ? "启动中…" : "启动"}
                      </Button>
                    )}
                  </div>
                );
              })}
              {profiles.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  还没有保存的运行配置。在 Strata 里用 <code>strata launch</code> 启动一次并保存预设后，这里就会出现。
                </p>
              )}
            </div>
          </>
        )}

        {overview?.error && overview.cliFound && (
          <p className="text-xs text-destructive">{overview.error}</p>
        )}
        {message && <p className="text-xs text-muted-foreground">{message}</p>}
        {error && <p className="break-words text-xs text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
