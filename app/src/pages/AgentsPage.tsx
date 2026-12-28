import { PageHeader } from "@/components/layout/PageHeader";
import { FieldSelect } from "@/components/ui/select";
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Plus, Trash2, Play, Bot, Pencil } from "lucide-react";
import { useAgents } from "@/store/agents";
import { tauri } from "@/lib/tauri";
import LocalModelPanel from "@/components/agents/LocalModelPanel";
import type { Agent, AgentKind, LocalModelOverview } from "@/types";
import { readAgentModel, withoutAgentModel, withAgentModel } from "@/lib/agentModel";
/** Codex 的 prompt 是位置参数，不能写成 --prompt；非 git 目录要加 --skip-git-repo-check */
const CODEX_DEFAULT_ARGS = "exec --skip-git-repo-check";
export default function AgentsPage() {
  const { agents, runs, refresh, refreshRuns, create, update, remove, run, cancel } = useAgents();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Agent | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<AgentKind>("codex");
  const [command, setCommand] = useState("codex");
  const [args, setArgs] = useState(CODEX_DEFAULT_ARGS);
  const [model, setModel] = useState("");
  const [description, setDescription] = useState("");
  const [showThinking, setShowThinking] = useState(true);
  const [localOverview, setLocalOverview] = useState<LocalModelOverview | null>(null);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [sessions, setSessions] = useState<Record<string, string | undefined>>({});
  useEffect(() => { refresh(); refreshRuns(); }, [refresh, refreshRuns]);
  const refreshLocal = useCallback(async () => {
    try {
      setLocalOverview(await tauri.localModelOverview());
    } catch {
      setLocalOverview({ cliFound: false, models: [], profiles: [], error: "读取本地模型信息失败" });
    }
  }, []);
  useEffect(() => { void refreshLocal(); }, [refreshLocal]);
  function resetForm() {
    setName(""); setDescription(""); setCommand("codex");
    setArgs(CODEX_DEFAULT_ARGS); setModel(""); setKind("codex"); setEditing(null);
    setShowThinking(true);
  }
  function openCreate() { resetForm(); setOpen(true); }
  function openEdit(a: Agent) {
    setEditing(a);
    setName(a.name); setKind(a.kind); setCommand(a.command);
    setArgs((a.kind !== "custom" ? withoutAgentModel(a.args) : a.args).join(" ")); setModel(a.kind !== "custom" ? readAgentModel(a.args) : ""); setDescription(a.description ?? "");
    setShowThinking(!a.args.includes("--hide-thinking"));
    setOpen(true);
  }
  async function handleSave() {
    if (!name.trim() || !command.trim()) return;
    const isLocal = kind === "local";
    const payload = {
      name: name.trim(), kind, command: command.trim(),
      // 本地模型的 command 存的是 Strata 运行配置名，args 只放一个开关
      args: isLocal
        ? (showThinking ? [] : ["--hide-thinking"])
        : kind !== "custom" ? withAgentModel(args.split(/\s+/).filter(Boolean), model) : args.split(/\s+/).filter(Boolean),
      description: description.trim() || undefined, enabled: true,
    };
    if (editing) await update(editing.id, payload);
    else await create(payload);
    setOpen(false);
    resetForm();
  }
  async function handleRun(a: Agent) {
    const text = (prompts[a.id] ?? "").trim();
    if (!text) return;
    try {
      const r = await run(a.id, text, sessions[a.id]);
      setPrompts((p) => ({ ...p, [a.id]: "" }));
      const id = r.id;
      const timer = setInterval(async () => {
        await refreshRuns();
        const cur = useAgents.getState().runs.find((x) => x.id === id);
        if (cur && cur.status !== "running") {
          clearInterval(timer);
          // 记下会话 ID，下一条消息就能接着聊
          if (cur.sessionId) setSessions((s) => ({ ...s, [a.id]: cur.sessionId }));
        }
      }, 1200);
    } catch (e) {
      setPrompts((p) => ({ ...p, [a.id]: `发送失败：${e}` }));
    }
  }
  function startNewSession(agentId: string) {
    setSessions((s) => ({ ...s, [agentId]: undefined }));
  }
  return (
    <div className="flex h-full flex-col">
      <PageHeader>
        <div>
          <h1 className="text-lg font-semibold">外部 Agent</h1>
          <p className="text-xs text-muted-foreground">通过命令行调用本地 agent 处理个人事务</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditing(null); }}>
          <DialogTrigger>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4" /> 新建 Agent</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editing ? "编辑 Agent" : "新建 Agent"}</DialogTitle>
              <DialogDescription>
                通过命令行列出本地可执行文件（如 <code>codex</code>、<code>claude</code>）以接入。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Input placeholder="名称（如：Codex CLI）" value={name} onChange={(e) => setName(e.target.value)} />
              <FieldSelect value={kind} onValueChange={(v) => { setKind(v as AgentKind); setModel(""); if (v === "kimi") { setCommand("kimi"); setArgs("--output-format stream-json --prompt {prompt}"); } else if (v === "codex") { setCommand("codex"); setArgs(CODEX_DEFAULT_ARGS); } else if (v === "local") { setCommand(localOverview?.profiles[0]?.id ?? ""); setArgs(""); setShowThinking(true); } }}>
                <option value="codex">Codex</option>
                <option value="kimi">Kimi Code</option>
                <option value="local">本地 Qwen（Strata）</option>
                <option value="custom">自定义</option>
              </FieldSelect>
              {kind === "local" ? (
                <div className="space-y-2">
                  <FieldSelect value={command} onValueChange={setCommand} aria-label="本地模型运行配置" placeholder="选择运行配置">
                    {(localOverview?.profiles ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id}{p.state === "ready" ? "（运行中）" : ""}
                      </option>
                    ))}
                  </FieldSelect>
                  {(localOverview?.profiles ?? []).length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      没有可用的运行配置。先在下方「本地模型」面板确认 Strata 已装好模型并保存了配置。
                    </p>
                  )}
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={showThinking} onChange={(e) => setShowThinking(e.target.checked)} />
                    显示模型的思考过程
                  </label>
                  <p className="text-xs text-muted-foreground">
                    本地模型只做对话，不会读写你的笔记文件；同一处（笔记 / 股票 / 知识库分类）的历史问答会一起发过去，方便接着聊。
                    发送前请先在「本地模型」面板把服务启动起来。
                  </p>
                </div>
              ) : (
                <>
                  <Input placeholder="可执行命令" value={command} onChange={(e) => setCommand(e.target.value)} />
                  {kind !== "custom" && <div className="space-y-1.5"><Input aria-label="Agent 模型" placeholder="模型（选填，例如 gpt-6-luna）" value={model} onChange={(e) => setModel(e.target.value)} /><p className="text-xs text-muted-foreground">留空继承所选 CLI 配置。填写后仅覆盖这个 Agent 的模型；实际可用性取决于登录账号和 CLI 版本。</p></div>}
                  <div className="space-y-1.5">
                    <Input placeholder="参数（空格分隔，使用 {prompt} 作为占位符）" value={args} onChange={(e) => setArgs(e.target.value)} />
                    <p className="text-xs text-muted-foreground">
                      {kind === "kimi" ? <>请先安装并登录 Kimi Code CLI。默认使用 --prompt 和 stream-json；模型留空继承 CLI 配置。非交互模式会自动处理工具调用，请仅在可信目录运行。</> : <>不写 <code>{"{prompt}"}</code> 时，prompt 会自动作为最后一个参数追加。
                      Codex 的用法是 <code>codex exec [PROMPT]</code>，prompt 是位置参数，
                      参数填 <code>exec --skip-git-repo-check</code>，不要写成 <code>exec --prompt</code>。
                      运行目录不是 git 仓库时 Codex 会以 “Not inside a trusted directory” 拒绝执行，
                      <code>--skip-git-repo-check</code> 就是解这个的，漏填时 App 也会自动补上。</>}
                    </p>
                  </div>
                </>
              )}
              <Textarea placeholder="说明（可选）" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setOpen(false)}>取消</Button>
              <Button onClick={handleSave} disabled={!name.trim() || !command.trim()}>{editing ? "保存" : "创建"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </PageHeader>
      <div className="grid flex-1 grid-cols-1 gap-4 overflow-hidden p-6 lg:grid-cols-2">
        <div className="flex flex-col gap-3 overflow-hidden">
          <h2 className="text-sm font-medium">已配置</h2>
          <ScrollArea className="min-h-0 flex-1 pr-2">
            <div className="mb-3">
              <LocalModelPanel overview={localOverview} onRefresh={refreshLocal} />
            </div>
            <div className="space-y-2">
              {agents.length === 0 && (
                <Card className="border-dashed">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2"><Bot className="h-4 w-4" /> 还没有 Agent</CardTitle>
                    <CardDescription>新建一个来调用本地的 Codex CLI、Kimi Code 或本地 Qwen 模型。</CardDescription>
                  </CardHeader>
                </Card>
              )}
              {agents.map((a: Agent) => (
                <Card key={a.id}>
                  <CardHeader className="flex flex-row items-start justify-between space-y-0">
                    <div>
                      <CardTitle className="flex items-center gap-2">{a.name}<Badge variant="secondary">{a.kind}</Badge></CardTitle>
                      {a.description && <CardDescription className="mt-1">{a.description}</CardDescription>}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="icon" variant="ghost" onClick={() => openEdit(a)} aria-label="编辑"><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" onClick={() => remove(a.id)} aria-label="删除"><Trash2 className="h-4 w-4 text-destructive" /></Button>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <div className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
                      {a.kind === "local" ? `Strata 配置：${a.command}` : `${a.command} ${a.args.join(" ")}`}
                    </div>
                    <Dialog>
                      <DialogTrigger>
                        <Button size="sm" variant="outline" className="w-full justify-start">
                          <Bot className="h-4 w-4" /> 打开对话（{runs.filter((r) => r.agentId === a.id).length} 条）
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-2xl">
                        <DialogHeader>
                          <DialogTitle>与 {a.name} 对话</DialogTitle>
                          <DialogDescription>
                            {a.kind === "local"
                              ? "本地模型只做对话，不会读写你的笔记文件；发送前请先在「本地模型」面板启动服务。"
                              : "Agent 在笔记仓库目录内工作，可以直接新建和修改你的 Markdown 笔记。"}
                            {a.kind !== "local" && (sessions[a.id] ? "当前是续接上一轮的会话。" : "这是新会话。")}
                          </DialogDescription>
                        </DialogHeader>
                        <ScrollArea className="min-h-0 flex-1 pr-3">
                          <div className="space-y-2">
                            {runs.filter((r) => r.agentId === a.id).length === 0 && (
                              <p className="text-xs text-muted-foreground">还没有对话记录。</p>
                            )}
                            {runs
                              .filter((r) => r.agentId === a.id)
                              .slice()
                              .reverse()
                              .map((r) => (
                                <div key={r.id} className="space-y-1 rounded-md border p-2">
                                  <div className="text-xs font-medium text-muted-foreground">你 · {new Date(r.startedAt).toLocaleTimeString()}</div>
                                  <div className="whitespace-pre-wrap text-sm">{r.prompt}</div>
                                  <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                                    {a.name}
                                    <Badge variant={r.status === "succeeded" ? "default" : r.status === "failed" ? "destructive" : "secondary"}>{r.status}</Badge>
                                  </div>
                                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">{r.output || r.error || "(无输出)"}</pre>
                                </div>
                              ))}
                          </div>
                        </ScrollArea>
                        <div className="space-y-2">
                          <Textarea
                            placeholder="接着说…（Enter 发送，Shift+Enter 换行）"
                            value={prompts[a.id] ?? ""}
                            onChange={(e) => setPrompts((p) => ({ ...p, [a.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleRun(a);
                              }
                            }}
                            rows={3}
                          />
                          <DialogFooter className="gap-2 sm:justify-between">
                            <Button variant="ghost" size="sm" onClick={() => startNewSession(a.id)}>新会话</Button>
                            <Button size="sm" onClick={() => void handleRun(a)} disabled={!(prompts[a.id] ?? "").trim()}>
                              <Play className="h-4 w-4" /> 发送
                            </Button>
                          </DialogFooter>
                        </div>
                      </DialogContent>
                    </Dialog>
                  </CardContent>
                </Card>
              ))}
            </div>
          </ScrollArea>
        </div>
        <div className="flex flex-col gap-3 overflow-hidden">
          <h2 className="text-sm font-medium">全部运行记录</h2>
          <ScrollArea className="min-h-0 flex-1 pr-2">
            <div className="space-y-2">
              {runs.length === 0 && <p className="text-xs text-muted-foreground">尚无运行记录。</p>}
              {runs.map((r) => (
                <Card key={r.id}>
                  <CardHeader className="flex flex-row items-start justify-between space-y-0">
                    <div>
                      <CardTitle className="text-sm">{r.prompt.slice(0, 80)}</CardTitle>
                      <CardDescription>{new Date(r.startedAt).toLocaleString()}</CardDescription>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={r.status === "succeeded" ? "default" : r.status === "failed" ? "destructive" : "secondary"}>{r.status}</Badge>
                      {r.status === "running" && (<Button size="sm" variant="outline" onClick={() => cancel(r.id)}>取消</Button>)}
                    </div>
                  </CardHeader>
                  <CardContent>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{r.output || r.error || "(无输出)"}</pre>
                  </CardContent>
                </Card>
              ))}
            </div>
          </ScrollArea>
        </div>
      </div>
    </div>
  );
}
