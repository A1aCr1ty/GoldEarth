import { PageHeader } from "@/components/layout/PageHeader";
import { FieldInput, PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useEffect, useMemo, useState } from "react";
import {
  BarChart3, Bot, CalendarClock, CircleAlert, Database, ExternalLink,
  FileText, History, LineChart, LoaderCircle, RefreshCw, Search, Settings2, Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import { useAgents } from "@/store/agents";
import { tauri } from "@/lib/tauri";
import { errText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  MACRO_TOPICS, MacroSettings, MacroSnapshot, MacroVideo, macroExcerpt,
  macroFinanceConfigure, macroFinanceStatus, macroFinanceSummarize, macroFinanceSync,
  macroSourceLabel, macroTopicCounts, macroVideoUrl,
} from "@/lib/macroFinance";

const when = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
}) : "尚未同步";
const shortDate = (value: string) => value ? new Date(value).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }) : "时间未知";
const views = (value: number) => value >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value || 0);

function Metric({ value, label }: { value: number | string; label: string }) {
  return <div><div className="font-mono text-2xl font-semibold tabular-nums">{value}</div><div className="mt-1 text-[11px] text-muted-foreground">{label}</div></div>;
}

function StatusBadge({ video }: { video: MacroVideo }) {
  if (video.summaryStatus === "ready") return <Badge variant="secondary" className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">{macroSourceLabel(video.summarySource)}</Badge>;
  if (video.summaryStatus === "running") return <Badge variant="secondary"><LoaderCircle className="mr-1 h-3 w-3 animate-spin" />总结中</Badge>;
  if (video.summaryStatus === "failed") return <Badge variant="destructive">总结失败</Badge>;
  return <Badge variant="outline">待总结</Badge>;
}

export default function MacroFinancePage() {
  const { agents, refresh: refreshAgents } = useAgents();
  const [snapshot, setSnapshot] = useState<MacroSnapshot | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("all");
  const [status, setStatus] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [cookie, setCookie] = useState("");
  const [cookieStatus, setCookieStatus] = useState("");
  const [cookieBusy, setCookieBusy] = useState(false);

  async function load(silent = true) {
    if (!silent) setAction("load");
    try {
      const data = await macroFinanceStatus();
      setSnapshot(data);
    } catch (e) {
      setError(errText(e));
    } finally {
      if (!silent) setAction("");
    }
  }

  useEffect(() => {
    void load(false);
    void refreshAgents();
    const timer = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(timer);
  }, [refreshAgents]);

  useEffect(() => {
    if (!settingsOpen) return;
    import("@tauri-apps/api/core").then(({ invoke }) => invoke<string>("bilibili_cookie")).then(value => {
      setCookie(value);
      setCookieStatus(value ? "已恢复本机保存的 Cookie" : "公开接口受限时需要登录 Cookie");
    }).catch(e => setCookieStatus(errText(e)));
  }, [settingsOpen]);

  async function sync(pages: number) {
    setAction(pages === 1 ? "sync" : "history"); setError(""); setMessage("");
    try {
      const data = await macroFinanceSync(pages);
      setSnapshot(data);
      setMessage(pages === 1
        ? `同步完成，新增 ${data.library.lastNewVideos} 条视频${data.settings.autoSummarize ? "，总结队列已启动" : ""}`
        : `历史回填完成，本次新增 ${data.library.lastNewVideos} 条视频`);
    } catch (e) {
      setError(errText(e));
      await load();
    } finally { setAction(""); }
  }

  async function summarize(bvid?: string) {
    setAction(bvid ? `summary:${bvid}` : "summaries"); setError(""); setMessage("");
    try {
      const data = await macroFinanceSummarize(bvid, true);
      setSnapshot(data);
      setMessage(bvid ? "已加入重新总结队列" : "已启动待处理与失败视频的总结队列");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }

  async function configure(patch: Partial<MacroSettings>) {
    if (!snapshot) return;
    const settings = { ...snapshot.settings, ...patch };
    setSnapshot({ ...snapshot, settings });
    setError("");
    try { setSnapshot(await macroFinanceConfigure(settings)); }
    catch (e) { setError(errText(e)); await load(); }
  }

  async function saveCookie(clear = false) {
    setCookieBusy(true); setCookieStatus("");
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("bilibili_cookie", { value: clear ? "" : cookie.trim() });
      if (clear) setCookie("");
      setCookieStatus(clear || !cookie.trim() ? "已清除本机 Cookie" : "已使用 Windows 用户级加密保存");
    } catch (e) { setCookieStatus(errText(e)); }
    finally { setCookieBusy(false); }
  }

  const videos = useMemo(() => snapshot?.library.videos ?? [], [snapshot]);
  const topics = useMemo(() => macroTopicCounts(videos), [videos]);
  const filtered = useMemo(() => videos.filter(video => {
    const text = `${video.title}\n${video.description}\n${video.summary}`.toLowerCase();
    const selectedTopic = MACRO_TOPICS.find(item => item.id === topic);
    return (!query.trim() || text.includes(query.trim().toLowerCase()))
      && (!selectedTopic || selectedTopic.pattern.test(text))
      && (status === "all" || video.summaryStatus === status || (status === "pending" && !video.summaryStatus));
  }), [videos, query, topic, status]);
  const selected = videos.find(video => video.bvid === selectedId) ?? null;
  const ready = videos.filter(video => video.summaryStatus === "ready").length;
  const pending = videos.filter(video => !video.summaryStatus || video.summaryStatus === "pending").length;
  const failed = videos.filter(video => video.summaryStatus === "failed").length;
  const enabledAgents = agents.filter(agent => agent.enabled);
  const nextSync = snapshot?.settings.autoSync && snapshot.library.lastSyncAt
    ? new Date(new Date(snapshot.library.lastSyncAt).getTime() + snapshot.settings.intervalHours * 3600000)
    : null;

  return <div className="flex h-full min-w-0 flex-col overflow-hidden">
    <PageHeader>
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><LineChart className="h-5 w-5" /></span>
        <div><h1 className="text-lg font-semibold">宏观金融分析</h1><p className="mt-1 text-xs text-muted-foreground">有猫译 · 宏观经济、资本市场与地缘政治视频研究</p></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={settingsOpen ? "secondary" : "outline"} onClick={() => setSettingsOpen(!settingsOpen)} aria-expanded={settingsOpen}><Settings2 className="h-3.5 w-3.5" />同步设置</Button>
        <Button size="sm" variant="outline" disabled={!!action || snapshot?.syncing} onClick={() => void sync(30)}><History className="h-3.5 w-3.5" />{action === "history" ? "回填中…" : "回填全部视频"}</Button>
        <Button size="sm" disabled={!!action || snapshot?.syncing} onClick={() => void sync(1)}><RefreshCw className={cn("h-3.5 w-3.5", (action === "sync" || snapshot?.syncing) && "animate-spin")} />{action === "sync" ? "同步中…" : "立即同步"}</Button>
      </div>
    </PageHeader>

    <div className="flex-1 space-y-5 overflow-y-auto p-5 lg:p-6">
      <section className="overflow-hidden rounded-2xl border bg-gradient-to-br from-primary/10 via-background to-background">
        <div className="flex flex-wrap items-start justify-between gap-5 p-5 lg:p-6">
          <div className="max-w-2xl">
            <div className="text-xs font-medium tracking-[0.2em] text-primary">MACRO RESEARCH DESK</div>
            <h2 className="mt-3 text-xl font-semibold leading-8">把长篇访谈整理成可检索的宏观观点</h2>
            <p className="mt-2 text-xs leading-6 text-muted-foreground">定时追踪 UP 主投稿，逐个生成结论、传导逻辑、资产含义与反证条件。字幕不可用时只依据官方 AI 内容或简介，并明确标注来源。</p>
          </div>
          <div className="flex gap-7"><Metric value={videos.length} label="已收录视频" /><Metric value={ready} label="AI 总结" /><Metric value={pending + failed} label="待处理 / 失败" /></div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 border-t px-5 py-3 text-[11px] text-muted-foreground lg:px-6">
          <span className="flex items-center gap-1.5"><Database className="h-3.5 w-3.5" />本地持久化 · UID {snapshot?.creatorId ?? "4717930"}</span>
          <span className="flex items-center gap-1.5"><CalendarClock className="h-3.5 w-3.5" />{snapshot?.settings.autoSync ? `应用运行时每 ${snapshot.settings.intervalHours} 小时检查` : "自动同步已关闭"}</span>
          <span>最近成功：{when(snapshot?.library.lastSuccessAt ?? null)}</span>
          {nextSync && <span>下次检查：{nextSync.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>}
        </div>
      </section>

      {(error || snapshot?.library.lastError) && <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs leading-5 text-destructive"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{error || snapshot?.library.lastError}</span></div>}
      {message && <div role="status" className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs text-primary">{message}</div>}

      {settingsOpen && <section className="space-y-5 rounded-xl border bg-card p-5">
        <div><h2 className="text-sm font-semibold">同步与总结设置</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">定时任务随桌面应用运行，退出应用后不会继续请求网络或调用 Agent。</p></div>
        <div className="grid gap-4 lg:grid-cols-4">
          <label className="flex items-start gap-3 rounded-lg border p-3"><FieldInput type="checkbox" className="mt-1 accent-primary" checked={snapshot?.settings.autoSync ?? true} onChange={e => void configure({ autoSync: e.target.checked })} /><span><span className="block text-xs font-medium">定时检查新视频</span><span className="mt-1 block text-[11px] leading-5 text-muted-foreground">每次读取最近 30 条投稿并合并去重</span></span></label>
          <label className="space-y-2 text-xs font-medium">同步频率<FieldSelect aria-label="同步频率" className="h-9 w-full rounded-md border bg-background px-3 text-xs" value={snapshot?.settings.intervalHours ?? 6} onChange={e => void configure({ intervalHours: Number(e.target.value) })}>{[1, 3, 6, 12, 24].map(hours => <option key={hours} value={hours}>每 {hours} 小时</option>)}</FieldSelect></label>
          <label className="space-y-2 text-xs font-medium">总结 Agent<FieldSelect aria-label="总结 Agent" className="h-9 w-full rounded-md border bg-background px-3 text-xs" value={snapshot?.settings.agentId ?? ""} onChange={e => void configure({ agentId: e.target.value || null })}><option value="">第一个可用 Agent</option>{enabledAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.name} · {agent.kind}</option>)}</FieldSelect></label>
          <label className="space-y-2 text-xs font-medium">并行总结数<FieldSelect aria-label="并行总结数" className="h-9 w-full rounded-md border bg-background px-3 text-xs" value={snapshot?.settings.summaryConcurrency ?? 3} onChange={e => void configure({ summaryConcurrency: Number(e.target.value) })}>{[1, 2, 3, 4].map(count => <option key={count} value={count}>{count} 个 Agent 进程</option>)}</FieldSelect></label>
        </div>
        <label className="flex items-start gap-3 rounded-lg border p-3"><FieldInput type="checkbox" className="mt-1 accent-primary" checked={snapshot?.settings.autoSummarize ?? true} onChange={e => void configure({ autoSummarize: e.target.checked })} /><span><span className="block text-xs font-medium">同步后自动总结新视频</span><span className="mt-1 block text-[11px] leading-5 text-muted-foreground">按并行设置同时调用多个独立 Agent 进程；关闭后仍可在列表中手动生成</span></span></label>
        {!enabledAgents.length && <p className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">尚未配置可用 Agent。请先到「系统 / Agent」新建并登录 Codex 或 Kimi，视频仍可正常同步。</p>}
        <details className="rounded-lg border p-4">
          <summary className="cursor-pointer text-xs font-medium">Bilibili 登录凭据与内容权限</summary>
          <p className="mt-3 text-[11px] leading-5 text-muted-foreground">投稿列表、字幕和官方 AI 内容可能要求登录。Cookie 仅用于本机 Rust 请求，使用 Windows 用户级加密保存，不会写入宏观金融数据文件。</p>
          <Input type="password" aria-label="宏观金融 Bilibili Cookie" autoComplete="off" placeholder="粘贴自己的 Bilibili Cookie" className="mt-3" value={cookie} onChange={e => setCookie(e.target.value)} />
          <div className="mt-3 flex gap-2"><Button size="sm" disabled={cookieBusy || !cookie.trim()} onClick={() => void saveCookie()}>保存 Cookie</Button><Button size="sm" variant="outline" disabled={cookieBusy} onClick={() => void saveCookie(true)}>清除</Button></div>
          <p role="status" className="mt-2 text-[11px] text-muted-foreground">{cookieStatus}</p>
        </details>
      </section>}

      {!!topics.length && <section className="rounded-xl border bg-card p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-medium"><BarChart3 className="h-4 w-4 text-primary" />宏观议题分布<span className="font-normal text-muted-foreground">按标题与总结归类，一条视频可属于多个议题</span></div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={topic === "all" ? "default" : "outline"} onClick={() => setTopic("all")}>全部议题</Button>
          {topics.map(item => <Button key={item.id} size="sm" variant={topic === item.id ? "default" : "outline"} onClick={() => setTopic(topic === item.id ? "all" : item.id)} aria-pressed={topic === item.id}>{item.label}<span className={cn("rounded-full px-1.5 py-0.5 text-[10px]", topic === item.id ? "bg-primary-foreground/15" : "bg-muted")}>{item.count}</span></Button>)}
        </div>
      </section>}

      <section className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-56 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input aria-label="搜索宏观金融视频" placeholder="搜索标题、简介或 AI 总结…" value={query} onChange={e => setQuery(e.target.value)} className="pl-9" /></div>
          <FieldSelect aria-label="总结状态" className="h-9 rounded-md border bg-background px-3 text-xs" value={status} onChange={e => setStatus(e.target.value)}><option value="all">全部状态</option><option value="ready">已有总结</option><option value="pending">等待总结</option><option value="running">总结中</option><option value="failed">总结失败</option></FieldSelect>
          <Button size="sm" variant="outline" disabled={!!action || snapshot?.summarizing || !videos.length} onClick={() => void summarize()}><Sparkles className="h-3.5 w-3.5" />{snapshot?.summarizing ? `最多 ${snapshot.settings.summaryConcurrency} 路并行` : "生成待处理总结"}</Button>
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground"><span>{filtered.length} / {videos.length} 条视频</span><span>{failed ? `${failed} 条失败，可重新加入队列` : "总结按发布时间由新到旧排列"}</span></div>

        {action === "load" && <div role="status" className="rounded-xl border border-dashed p-12 text-center text-sm text-muted-foreground"><LoaderCircle className="mx-auto mb-3 h-6 w-6 animate-spin" />正在读取本地宏观金融资料…</div>}
        {!videos.length && action !== "load" && <div className="rounded-xl border border-dashed p-12 text-center"><LineChart className="mx-auto mb-3 h-9 w-9 text-muted-foreground/50" /><p className="text-sm font-medium">开始建立你的宏观视频研究库</p><p className="mx-auto mt-2 max-w-lg text-xs leading-6 text-muted-foreground">点击「立即同步」读取最近 30 条投稿；需要整理历史内容时，点击「回填全部视频」。若 B 站触发风控，请先在同步设置中保存 Cookie。</p><Button className="mt-5" onClick={() => void sync(1)} disabled={!!action}><RefreshCw className="h-4 w-4" />同步最近视频</Button></div>}
        {!!videos.length && !filtered.length && <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">没有符合当前议题、状态和关键词的视频</div>}

        <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
          {filtered.map(video => <article key={video.bvid} className="group flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-primary/40 sm:flex-row">
            <PlainButton className="relative block shrink-0 overflow-hidden bg-muted sm:w-48 lg:w-52" onClick={() => setSelectedId(video.bvid)} aria-label={`查看 ${video.title} 的总结`}>
              {video.cover ? <img src={video.cover} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-video h-full w-full object-cover transition-transform group-hover:scale-[1.02]" /> : <div className="flex aspect-video items-center justify-center"><FileText className="h-8 w-8 text-muted-foreground/40" /></div>}
              {video.duration && <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-white">{video.duration}</span>}
            </PlainButton>
            <div className="flex min-w-0 flex-1 flex-col p-4">
              <div className="flex flex-wrap items-center gap-2"><StatusBadge video={video} /><span className="text-[11px] text-muted-foreground">{shortDate(video.publishedAt)}</span><span className="ml-auto text-[11px] text-muted-foreground">{views(video.views)} 播放</span></div>
              <PlainButton onClick={() => setSelectedId(video.bvid)} className="mt-3 text-left text-sm font-semibold leading-6 hover:text-primary">{video.title}</PlainButton>
              <p className="mt-2 line-clamp-3 text-xs leading-5 text-muted-foreground">{video.summaryStatus === "ready" ? macroExcerpt(video.summary) : video.summaryError || video.description || "等待获取视频内容并生成 AI 总结。"}</p>
              <div className="mt-auto flex items-center gap-2 pt-4">
                <Button size="sm" variant="ghost" onClick={() => setSelectedId(video.bvid)}><FileText className="h-3.5 w-3.5" />{video.summaryStatus === "ready" ? "阅读总结" : "查看详情"}</Button>
                {(video.summaryStatus === "failed" || !video.summaryStatus || video.summaryStatus === "pending") && <Button size="sm" variant="ghost" disabled={!!action || snapshot?.summarizing} onClick={() => void summarize(video.bvid)}><Sparkles className="h-3.5 w-3.5" />生成</Button>}
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">{video.bvid}</span>
              </div>
            </div>
          </article>)}
        </div>
      </section>
      <p className="pb-2 text-center text-[11px] leading-6 text-muted-foreground">AI 总结是对原作者观点的整理，不代表本应用立场，也不构成投资建议。关键数据和完整语境请打开原视频核对。</p>
    </div>

    <Dialog open={!!selected} onOpenChange={open => { if (!open) setSelectedId(null); }}>
      <DialogContent className="flex max-h-[88vh] max-w-4xl flex-col overflow-hidden p-0">
        {selected && <>
          <DialogHeader className="shrink-0 border-b px-6 py-5 pr-12">
            <div className="flex flex-wrap items-center gap-2"><StatusBadge video={selected} /><span className="text-xs text-muted-foreground">{shortDate(selected.publishedAt)} · {selected.duration || "时长未知"} · {views(selected.views)} 播放</span></div>
            <DialogTitle className="pt-2 text-base leading-7">{selected.title}</DialogTitle>
            <DialogDescription className="text-left font-mono text-[11px]">{selected.bvid} · 总结生成于 {when(selected.summarizedAt)}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {selected.summaryStatus === "ready" && <MarkdownView source={selected.summary} />}
            {selected.summaryStatus === "running" && <div role="status" className="flex flex-col items-center py-16 text-sm text-muted-foreground"><LoaderCircle className="mb-3 h-7 w-7 animate-spin text-primary" />Agent 正在整理这条视频，完成后会自动显示在这里。</div>}
            {selected.summaryStatus === "failed" && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs leading-6 text-destructive">{selected.summaryError || "总结失败，请重试"}</div>}
            {(!selected.summaryStatus || selected.summaryStatus === "pending") && <div className="py-12 text-center"><Bot className="mx-auto mb-3 h-8 w-8 text-muted-foreground/50" /><p className="text-sm font-medium">这条视频还没有 AI 总结</p><p className="mt-2 text-xs text-muted-foreground">将优先使用字幕，其次使用 Bilibili 官方 AI 内容，最后才使用标题与简介。</p><Button className="mt-5" disabled={!!action || snapshot?.summarizing} onClick={() => void summarize(selected.bvid)}><Sparkles className="h-4 w-4" />生成这条总结</Button></div>}
            <details className="mt-6 rounded-lg border bg-muted/20 p-4"><summary className="cursor-pointer text-xs font-medium">查看视频原始简介</summary><p className="mt-3 whitespace-pre-wrap break-words text-xs leading-6 text-muted-foreground">{selected.description || "UP 主未填写视频简介"}</p></details>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-6 py-4">
            <div className="text-[11px] text-muted-foreground">{selected.summarySource === "description" ? "当前总结仅覆盖标题与简介，不代表完整视频内容。" : "内容由 AI 整理，请结合原视频核对。"}</div>
            <div className="flex gap-2"><Button size="sm" variant="outline" disabled={!!action || snapshot?.summarizing} onClick={() => void summarize(selected.bvid)}><RefreshCw className="h-3.5 w-3.5" />重新总结</Button><Button size="sm" onClick={() => void tauri.openReader(macroVideoUrl(selected), selected.title).catch(e => setError(errText(e)))}><ExternalLink className="h-3.5 w-3.5" />打开原视频</Button></div>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}
