import { PageHeader } from "@/components/layout/PageHeader";
import { PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark, BookOpenText, CalendarDays, Check, CircleAlert, ExternalLink,
  FileText, Globe2, Landmark, LoaderCircle, RefreshCw, Search, WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { errText } from "@/lib/errors";
import { tauri } from "@/lib/tauri";
import {
  filterResearchItems, isResearchToday, latestResearchSuccess, readResearchCollection,
  RESEARCH_CATEGORIES, ResearchCollection, ResearchItem, ResearchReport,
  researchCategoryLabel, researchInstitutions, researchItems, researchRegionLabel,
  researchReportFeed, writeResearchCollection,
} from "@/lib/researchReports";

const publishedDate = (value: string | null) => {
  if (!value) return "发布日期未知";
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }) : value;
};
const checkedDate = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "尚未成功";

function Metric({ value, label }: { value: number; label: string }) {
  return <div><div className="font-mono text-2xl font-semibold tabular-nums">{value}</div><div className="mt-1 text-[11px] text-muted-foreground">{label}</div></div>;
}

function Metadata({ label, value }: { label: string; value: string | number | null }) {
  if (value === null || value === "") return null;
  return <div className="rounded-lg bg-muted/40 p-3"><div className="text-[11px] text-muted-foreground">{label}</div><div className="mt-1 break-words text-xs font-medium leading-5">{value}</div></div>;
}

export default function ResearchReportsPage() {
  const [report, setReport] = useState<ResearchReport | null>(null);
  const [collection, setCollection] = useState<ResearchCollection>({ saved: {}, read: [] });
  const [query, setQuery] = useState("");
  const [region, setRegion] = useState("all");
  const [category, setCategory] = useState("all");
  const [institution, setInstitution] = useState("all");
  const [days, setDays] = useState(14);
  const [view, setView] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const fetching = useRef(false);

  const refresh = useCallback(async (force = false) => {
    if (fetching.current) return;
    fetching.current = true;
    setLoading(true);
    setError("");
    try {
      const data = await researchReportFeed(force);
      if (mounted.current) setReport(data);
    } catch (reason) {
      if (mounted.current) setError(errText(reason));
    } finally {
      fetching.current = false;
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    setCollection(readResearchCollection(window.localStorage));
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30 * 60 * 1000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const allItems = useMemo(() => researchItems(report), [report]);
  const institutions = useMemo(() => researchInstitutions(allItems), [allItems]);
  const baseItems = view === "saved" ? Object.values(collection.saved) : allItems;
  const visible = useMemo(() => filterResearchItems(baseItems, {
    query, region, category, institution, days, view, read: collection.read,
  }), [baseItems, query, region, category, institution, days, view, collection.read]);
  const read = useMemo(() => new Set(collection.read), [collection.read]);
  const selected = allItems.find(item => item.id === selectedId) || collection.saved[selectedId || ""] || null;
  const failed = report?.sources.filter(source => source.error).length || 0;
  const domestic = allItems.filter(item => item.region === "domestic").length;
  const overseas = allItems.length - domestic;
  const today = allItems.filter(item => isResearchToday(item)).length;

  function updateCollection(next: ResearchCollection) {
    setCollection(next);
    if (!writeResearchCollection(window.localStorage, next)) setError("收藏或已读状态未能保存，当前更改仅在本次页面有效");
  }

  function markRead(item: ResearchItem) {
    if (read.has(item.id)) return;
    updateCollection({ ...collection, read: [...collection.read, item.id].slice(-5000) });
  }

  function showDetails(item: ResearchItem) {
    setSelectedId(item.id);
    markRead(item);
  }

  function toggleSaved(item: ResearchItem) {
    const saved = { ...collection.saved };
    if (saved[item.id]) delete saved[item.id];
    else saved[item.id] = item;
    updateCollection({ ...collection, saved });
  }

  async function openOriginal(item: ResearchItem, pdf = false) {
    try {
      await tauri.openReader(pdf && item.pdfUrl ? item.pdfUrl : item.url, item.title);
      markRead(item);
    } catch (reason) {
      setError(`原文打开失败：${errText(reason)}`);
    }
  }

  function clearFilters() {
    setQuery("");
    setRegion("all");
    setCategory("all");
    setInstitution("all");
    setDays(14);
  }

  return <div className="flex h-full min-w-0 flex-col overflow-hidden">
    <PageHeader>
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><BookOpenText className="h-5 w-5" /></span>
        <div><h1 className="text-lg font-semibold">投资研报</h1><p className="mt-1 text-xs text-muted-foreground">国内券商研报 · 海外投行与资管机构公开研究</p></div>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant={sourcesOpen ? "secondary" : "outline"} onClick={() => setSourcesOpen(!sourcesOpen)} aria-expanded={sourcesOpen}><Globe2 className="h-3.5 w-3.5" />来源状态</Button>
        <Button size="sm" disabled={loading} onClick={() => void refresh(true)}><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />{loading ? "更新中…" : "更新研报"}</Button>
      </div>
    </PageHeader>

    <div className="flex-1 space-y-5 overflow-y-auto p-5 lg:p-6">
      <section className="rounded-2xl border bg-gradient-to-br from-primary/10 via-background to-background p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-2xl">
            <div className="text-xs font-medium tracking-[0.2em] text-primary">GLOBAL RESEARCH DESK</div>
            <h2 className="mt-3 text-xl font-semibold leading-8">每天汇总机构研究，把观点放回原文里阅读</h2>
            <p className="mt-2 text-xs leading-6 text-muted-foreground">国内研报来自公开目录，覆盖个股、行业、策略与宏观；海外按机构官网发现最新公开研究。评级和目标价是机构观点，不代表本应用建议。</p>
          </div>
          <div className="flex gap-7"><Metric value={today} label="今日发布" /><Metric value={domestic} label="国内研报" /><Metric value={overseas} label="海外研究" /><Metric value={institutions.length} label="覆盖机构" /></div>
        </div>
        <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t pt-3 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" />应用运行时每天自动检查，页面内每 30 分钟同步缓存</span>
          <span>最近成功：{checkedDate(latestResearchSuccess(report))}</span>
          <span>仅公开内容 · 不绕过登录或付费权限</span>
        </div>
      </section>

      {(error || report?.warning) && <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs leading-5 text-destructive"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{error || report?.warning}</span></div>}
      {!!failed && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400"><span className="flex items-center gap-2"><WifiOff className="h-4 w-4" />{failed} 个来源暂不可用；有历史数据的来源仍展示上次成功结果。</span><PlainButton className="underline underline-offset-4" onClick={() => setSourcesOpen(true)}>查看原因</PlainButton></div>}

      {sourcesOpen && <section className="rounded-xl border bg-card">
        <div className="flex items-center justify-between p-4"><div><h2 className="text-sm font-semibold">来源状态与缓存</h2><p className="mt-1 text-[11px] text-muted-foreground">成功来源缓存 6 小时；失败来源 15 分钟后重试。手动更新不等待缓存到期。</p></div></div>
        <div className="grid grid-cols-1 border-t md:grid-cols-2 xl:grid-cols-4">
          {report?.sources.map(source => <div key={source.id} className="border-b p-4 md:border-r">
            <div className="flex items-start justify-between gap-2"><div><div className="text-xs font-medium">{source.name}</div><div className="mt-1 text-[11px] text-muted-foreground">{researchRegionLabel(source.region)} · {source.items.length} 条</div></div><span className={cn("text-[11px]", source.error ? "text-amber-600 dark:text-amber-400" : "text-primary")}>{source.error ? (source.items.length ? "历史缓存" : "不可用") : "已获取"}</span></div>
            <p className="mt-3 text-[11px] leading-5 text-muted-foreground">最近成功：{checkedDate(source.fetchedAt)}<br />最近检查：{checkedDate(source.checkedAt)}</p>
            {source.error && <p className="mt-2 break-words text-[11px] leading-5 text-amber-700 dark:text-amber-400">{source.error}</p>}
          </div>)}
          {!report && <div className="p-6 text-xs text-muted-foreground">正在读取来源状态…</div>}
        </div>
      </section>}

      <section className="space-y-4">
        <div className="flex flex-wrap gap-2" aria-label="研报地区">
          {[["all", "全部研报"], ["domestic", "国内机构"], ["overseas", "海外机构"]].map(([id, label]) => <Button key={id} size="sm" variant={region === id ? "default" : "outline"} aria-pressed={region === id} onClick={() => setRegion(id)}>{label}</Button>)}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg bg-muted p-1">{[["all", "全部"], ["unread", "未读"], ["saved", "我的收藏"]].map(([id, label]) => <PlainButton key={id} aria-pressed={view === id} onClick={() => setView(id)} className={cn("rounded-md px-3 py-1.5 text-xs transition-colors", view === id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>{label}{id === "saved" && ` ${Object.keys(collection.saved).length}`}</PlainButton>)}</div>
          <div className="relative min-w-56 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input aria-label="搜索投资研报" placeholder="搜索标题、机构、分析师、股票或行业…" value={query} onChange={event => setQuery(event.target.value)} className="pl-9" /></div>
          <FieldSelect aria-label="研报机构" className="h-9 max-w-52 rounded-md border bg-background px-2 text-xs" value={institution} onChange={event => setInstitution(event.target.value)}><option value="all">全部机构</option>{institutions.map(name => <option key={name} value={name}>{name}</option>)}</FieldSelect>
          <FieldSelect aria-label="研报类型" className="h-9 rounded-md border bg-background px-2 text-xs" value={category} onChange={event => setCategory(event.target.value)}><option value="all">全部类型</option>{RESEARCH_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</FieldSelect>
          <FieldSelect aria-label="研报发布时间" className="h-9 rounded-md border bg-background px-2 text-xs" value={days} onChange={event => setDays(Number(event.target.value))}><option value={1}>最近 24 小时</option><option value={7}>最近 7 天</option><option value={14}>最近 14 天</option><option value={30}>最近 30 天</option><option value={0}>不限时间</option></FieldSelect>
        </div>
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground"><span>{visible.length} 条研究 · 按发布日期排序{days > 0 && " · 不包含日期未知条目"}</span>{(query || region !== "all" || category !== "all" || institution !== "all" || days !== 14) && <PlainButton className="text-primary hover:underline" onClick={clearFilters}>重置筛选</PlainButton>}</div>

        {loading && !report && <div role="status" className="rounded-xl border border-dashed p-14 text-center text-sm text-muted-foreground"><LoaderCircle className="mx-auto mb-3 h-7 w-7 animate-spin text-primary" />正在检索国内外机构研报，首次更新可能需要几十秒…</div>}
        {!visible.length && !(loading && !report) && <div className="rounded-xl border border-dashed p-12 text-center"><FileText className="mx-auto mb-3 h-9 w-9 text-muted-foreground/50" /><p className="text-sm font-medium">{view === "saved" ? "当前没有匹配的收藏" : "暂无匹配研报"}</p><p className="mx-auto mt-2 max-w-lg text-xs leading-6 text-muted-foreground">{view === "saved" ? "点击研报卡片上的收藏，标题、摘要和原文链接会保存在本机。" : "可放宽时间范围、清除关键词或切换机构；来源不可用时请查看来源状态。"}</p>{view !== "saved" && <Button className="mt-5" size="sm" variant="outline" onClick={clearFilters}>重置筛选</Button>}</div>}

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {visible.map(item => {
            const saved = !!collection.saved[item.id];
            const unread = !read.has(item.id);
            return <article key={item.id} className={cn("flex min-w-0 flex-col rounded-xl border bg-card p-5 transition-colors hover:border-primary/40", !unread && "bg-muted/10")}>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="rounded-md bg-primary/10 px-2 py-1 font-medium text-primary">{researchCategoryLabel(item.category)}</span>
                <span className="rounded-md bg-muted px-2 py-1 text-muted-foreground">{researchRegionLabel(item.region)}</span>
                {item.rating && <span className="rounded-md bg-red-500/10 px-2 py-1 text-red-700 dark:text-red-400">{item.rating}</span>}
                {unread && <span className="ml-auto flex items-center gap-1.5 text-primary"><span className="h-1.5 w-1.5 rounded-full bg-primary" />未读</span>}
              </div>
              <PlainButton onClick={() => showDetails(item)} className="mt-3 text-left text-base font-semibold leading-7 hover:text-primary">{item.title}</PlainButton>
              <p className="mt-2 line-clamp-3 text-xs leading-6 text-muted-foreground">{item.summary || (item.region === "domestic" ? "公开目录未提供摘要，可查看机构、评级与目标价信息，或打开 PDF 阅读全文。" : "官网未提供摘要，可打开公开原文查看完整内容。")}</p>
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1.5"><Landmark className="h-3.5 w-3.5" />{item.institution}</span>
                {item.stockName && <span>{item.stockName}{item.stockCode ? ` ${item.stockCode}` : ""}</span>}
                {item.industry && <span>{item.industry}</span>}
              </div>
              <div className="mt-auto pt-4">
                <div className="flex items-center justify-between gap-3 text-[11px] text-muted-foreground"><span>{publishedDate(item.publishedAt)}{item.pages ? ` · ${item.pages} 页` : ""}</span><span>{item.access}</span></div>
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button size="sm" variant="outline" onClick={() => showDetails(item)}><FileText className="h-3.5 w-3.5" />查看详情</Button>
                  <Button size="sm" variant={saved ? "secondary" : "ghost"} aria-pressed={saved} onClick={() => toggleSaved(item)}><Bookmark className={cn("h-3.5 w-3.5", saved && "fill-current")} />{saved ? "已收藏" : "收藏"}</Button>
                  <Button size="sm" variant="ghost" className="ml-auto" disabled={!unread} onClick={() => markRead(item)}><Check className="h-3.5 w-3.5" />{unread ? "标已读" : "已读"}</Button>
                </div>
              </div>
            </article>;
          })}
        </div>
      </section>
      <p className="pb-2 text-center text-[11px] leading-6 text-muted-foreground">海外条目为机构官网公开研究文章或摘要，不等同于机构客户版完整研报。所有观点、评级与预测请结合原文和发布日期独立判断，不构成投资建议。</p>
    </div>

    <Dialog open={!!selected} onOpenChange={open => { if (!open) setSelectedId(null); }}>
      <DialogContent className="flex max-h-[88vh] max-w-3xl flex-col overflow-hidden p-0">
        {selected && <>
          <DialogHeader className="shrink-0 border-b px-6 py-5 pr-12">
            <div className="flex flex-wrap items-center gap-2 text-[11px]"><span className="rounded-md bg-primary/10 px-2 py-1 font-medium text-primary">{researchCategoryLabel(selected.category)}</span><span className="text-muted-foreground">{researchRegionLabel(selected.region)} · {publishedDate(selected.publishedAt)}</span></div>
            <DialogTitle className="pt-2 text-base leading-7">{selected.title}</DialogTitle>
            <DialogDescription className="text-left text-xs">{selected.institution} · {selected.source}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Metadata label="研究机构" value={selected.institution} />
              <Metadata label="分析师 / 作者" value={selected.authors || null} />
              <Metadata label="发布日期" value={publishedDate(selected.publishedAt)} />
              <Metadata label="相关股票" value={selected.stockName ? `${selected.stockName}${selected.stockCode ? ` (${selected.stockCode})` : ""}` : null} />
              <Metadata label="所属行业" value={selected.industry} />
              <Metadata label="机构评级" value={selected.rating} />
              <Metadata label="此前评级" value={selected.previousRating} />
              <Metadata label="目标价" value={selected.targetPrice} />
              <Metadata label="报告页数" value={selected.pages ? `${selected.pages} 页` : null} />
            </div>
            <section className="mt-5 rounded-xl border p-4"><h3 className="text-xs font-semibold">公开摘要</h3><p className="mt-3 whitespace-pre-wrap break-words text-xs leading-6 text-muted-foreground">{selected.summary || "来源未提供公开摘要。这里不会根据标题推测报告结论，请打开原文阅读完整内容。"}</p></section>
            <div className="mt-4 rounded-lg bg-muted/40 p-3 text-[11px] leading-5 text-muted-foreground">内容权限：{selected.access}。{selected.region === "overseas" ? "该条目来自机构官网公开页面，不代表已取得机构客户版完整研报。" : "PDF 由东方财富公开研报中心提供，报告版权归原作者所有。"}</div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-6 py-4">
            <Button size="sm" variant={collection.saved[selected.id] ? "secondary" : "ghost"} onClick={() => toggleSaved(selected)}><Bookmark className={cn("h-3.5 w-3.5", collection.saved[selected.id] && "fill-current")} />{collection.saved[selected.id] ? "已收藏" : "收藏"}</Button>
            <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void openOriginal(selected)}><ExternalLink className="h-3.5 w-3.5" />来源页面</Button>{selected.pdfUrl && <Button size="sm" onClick={() => void openOriginal(selected, true)}><BookOpenText className="h-3.5 w-3.5" />阅读公开 PDF</Button>}{!selected.pdfUrl && <Button size="sm" onClick={() => void openOriginal(selected)}><BookOpenText className="h-3.5 w-3.5" />阅读公开原文</Button>}</div>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}
