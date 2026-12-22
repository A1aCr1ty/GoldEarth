import { FieldInput, PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArcMenu, popup, type Actions, type Popup } from "@/components/markdown/ArcMenu";
import { tauri } from "@/lib/tauri";
import { arcMarks } from "@/components/markdown/marks";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FilePlus2, CalendarDays, FolderPlus, ArrowDownAZ, RefreshCw, Columns2, ExternalLink, Pin, Star, Pencil, Copy, CopyPlus, FolderInput, Folder, FolderOpen, ListChecks, FileText, PanelLeft, Ellipsis, Search, X, Layers, ChevronRight, Bot, Plus, Trash2, Save, Maximize2, Minimize2, SlidersHorizontal } from "lucide-react";
import { useNotes, currentNote } from "@/store/notes";
import { useCategories } from "@/store/categories";
import { MarkdownEditor } from "@/components/markdown/MarkdownEditor";
import { NoteAgentChat } from "@/components/agent/NoteAgentChat";
import type { AgentRun, Note, NoteFormat } from "@/types";
/** 表单载入时的快照，用来判断用户之后有没有改动过 */
type NoteSnapshot = { id: string; modified?: string; title: string; content: string; categoryId: string | null; format: NoteFormat; tags: string };
function sameForm(a: NoteSnapshot, b: NoteSnapshot) {
  return a.id === b.id && a.title === b.title && a.content === b.content &&
    a.categoryId === b.categoryId && a.format === b.format && a.tags === b.tags;
}
function snapshotOf(n: Note): NoteSnapshot {
  return {
    id: n.id,
    modified: n.modified,
    title: n.title,
    content: n.content,
    categoryId: n.categoryId,
    format: n.format,
    tags: n.tags.join(", "),
  };
}
export default function NotesPage() {
  const { items, refresh, currentId, select, create, update, remove } = useNotes();
  const categories = useCategories((s) => s.items);
  const refreshCategories = useCategories((s) => s.refresh);
  const note = useNotes(currentNote);
  const [focused, setFocused] = useState(false);
  const [details, setDetails] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [format, setFormat] = useState<NoteFormat>("markdown");
  const [tagsInput, setTagsInput] = useState("");
  const [conflict, setConflict] = useState<string | null>(null);
  /** Agent 在磁盘上改了笔记，但你本地还有没保存的改动 */
  const [external, setExternal] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filteredItems = items.filter((n) => `${n.title} ${n.content} ${n.tags.join(" ")}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const [menu, setMenu] = useState<Popup>();
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState(224);
  const [pins, setPins] = useState<string[]>([]);
  const [stars, setStars] = useState<string[]>([]);
  const [closed, setClosed] = useState<string[]>([]);
  const [sort, setSort] = useState("更新时间");
  const [sideId, setSideId] = useState<string>();
  const [request, setRequest] = useState<{text: string}>();
  const [ready, setReady] = useState(false);
  const [native, setNative] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const side = items.find(item => item.id === sideId && item.id !== note?.id);
  const createCategory = useCategories(s => s.create);
  useEffect(() => {
    try {
      const prefs = JSON.parse(localStorage.getItem("goldEarth.noteWorkspace") || "{}");
      if (Array.isArray(prefs.pins)) setPins(prefs.pins);
      if (Array.isArray(prefs.stars)) setStars(prefs.stars);
      if (Array.isArray(prefs.closed)) setClosed(prefs.closed);
      if (typeof prefs.width === "number") setWidth(prefs.width);
      if (prefs.sort) setSort(prefs.sort);
    } catch { /* Local preferences are optional. */ }
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try { localStorage.setItem("goldEarth.noteWorkspace", JSON.stringify({ pins, stars, closed, sort, width })); } catch { /* session only */ }
  }, [ready, pins, stars, closed, sort, width]);
  useEffect(() => {
    if (!native) return;
    const sync = () => { if (!saving.current) void refresh(); };
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [native, refresh]);
  useEffect(() => { setMenu(undefined); setRequest(undefined); }, [currentId]);
  const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(x => x !== id) : [...list, id];
  const ordered = [...filteredItems].sort((a,b) => sort === "名称" ? a.title.localeCompare(b.title, "zh-CN")
    : sort === "创建时间" ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt));
  const folders = [...categories.map(c => ({ id: c.id, name: c.name })), { id: "", name: "未分类" }];
  const pinned = pins.flatMap(id => ordered.filter(n => n.id === id));
  const favorites = stars.flatMap(id => ordered.filter(n => n.id === id));

  async function openNative(id: string, reveal = false) {
    if (!await handleSave()) return;
    await tauri.openNoteNative(id, reveal);
    if (!reveal) setNative(true);
  }
  async function createDocument(folder: string | null, name = "未命名笔记", body = "") {
    if (!await handleSave()) return;
    const n = await create({ categoryId: folder, title: name, format: "markdown", content: body, tags: [] });
    setQuery("");
    setClosed(prev => prev.filter(id => id !== (folder ?? "")));
    select(n.id);
    if (!body) requestAnimationFrame(() => titleRef.current?.select());
  }
  async function move(n: Note, folder: string | null) {
    if (n.id === currentId) setCategoryId(folder);
    else await update(n.id, { title: n.title, content: n.content, format: n.format, tags: n.tags, categoryId: folder, expectedModified: n.modified });
    setClosed(prev => prev.filter(id => id !== (folder ?? "")));
  }
  function listActions(folder: string | null = null): Actions {
    return [
      { label: "新建文档", icon: FilePlus2, hint: "Ctrl N", run: () => createDocument(folder) },
      { label: "今日笔记", icon: CalendarDays, run: () => {
        const today = new Date().toLocaleDateString("sv-SE");
        const found = items.find(n => n.title === today && n.categoryId === folder);
        return found ? handleSelect(found.id) : createDocument(folder, today);
      }},
      { label: "新建分类", icon: FolderPlus, run: async () => {
        const name = window.prompt("新分类名称")?.trim();
        if (name) await createCategory({ name });
      }},
      null, { label: "排序方式", icon: ArrowDownAZ, children: ["更新时间","创建时间","名称"].map(label => ({
        label, hint: sort === label ? "✓" : "", run: () => setSort(label)
      })) },
      { label: "刷新列表", icon: RefreshCw, run: async () => { if (await handleSave()) await Promise.all([refresh(), refreshCategories()]); } },
    ];
  }
  function noteActions(n: Note): Actions {
    const active = n.id === currentId;
    return [
      { label: "在分屏中打开", icon: Columns2, disabled: active || !note, run: () => { setChatOpen(false); setSideId(n.id); } },
      { label: "在 ArcMD 中打开", icon: ExternalLink, run: () => openNative(n.id) },
      null,
      { label: pins.includes(n.id) ? "取消置顶" : "置顶", icon: Pin, run: () => setPins(toggle(pins,n.id)) },
      { label: stars.includes(n.id) ? "从收藏中移除" : "添加到收藏", icon: Star, run: () => setStars(toggle(stars,n.id)) },
      null,
      { label: "重命名…", icon: Pencil, run: async () => {
        if (!active && !await handleSave()) return;
        select(n.id);
        requestAnimationFrame(() => { titleRef.current?.focus(); titleRef.current?.select(); });
      }},
      { label: "复制正文", icon: Copy, run: () => navigator.clipboard.writeText(active ? content : n.content) },
      { label: "创建副本", icon: CopyPlus, run: async () => {
        if (!await handleSave()) return;
        const original = active ? { title, content, categoryId, format, tags: tagsInput.split(/[,\s]+/).filter(Boolean) } : n;
        const duplicate = await create({ title: original.title + " 副本", content: original.content, format: original.format, tags: original.tags, categoryId: original.categoryId });
        setQuery(""); setClosed(prev => prev.filter(id => id !== (original.categoryId ?? ""))); select(duplicate.id);
      }},
      { label: "移到分类", icon: FolderInput, children: folders.map(f => ({
        label: f.name, icon: Folder, disabled: (active ? categoryId : n.categoryId) === (f.id || null),
        run: () => move(n, f.id || null)
      })) },
      { label: "在文件夹中显示", icon: FolderOpen, run: () => openNative(n.id, true) },
      null,
      { label: "删除笔记", icon: Trash2, danger: true, run: async () => {
        if (active) return handleDelete();
        if (confirm("确定删除「" + n.title + "」？")) await remove(n.id);
      }},
    ];
  }
  function row(n: Note) {
    const Icon = n.format === "todo" ? ListChecks : FileText;
    return <PlainButton key={n.id} className="arc-file" title={n.title || "未命名笔记"} aria-current={currentId === n.id}
      draggable onDragStart={e => e.dataTransfer.setData("application/x-goldearth-note", n.id)}
      onClick={() => void handleSelect(n.id)} onContextMenu={e => setMenu(popup(e, noteActions(n)))}>
      <Icon size={15} /><span className="min-w-0 flex-1 truncate text-left">{currentId === n.id ? title || "未命名笔记" : n.title || "未命名笔记"}</span>
      {stars.includes(n.id) && <Star size={12} fill="currentColor" />}
    </PlainButton>;
  }
  const [reloadTick, setReloadTick] = useState(0);
  const [saveStatus, setSaveStatus] = useState("已自动保存");
  /** 已载入进表单的那份内容 */
  const loaded = useRef<NoteSnapshot | null>(null);
  /** 表单相对载入内容是否有改动，用它决定能不能覆盖编辑区 */
  const formDirty = useRef(false);
  const draft = useRef<NoteSnapshot | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const blocked = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handleSave = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (saving.current) return saving.current;
    if (blocked.current) return Promise.resolve(false);
    const task = async () => {
      // 串行写入；保存期间继续输入的内容在下一轮写入，不能被旧响应覆盖。
      while (draft.current && loaded.current && !sameForm(draft.current, loaded.current)) {
        const submitted = { ...draft.current };
        const base = loaded.current;
        setSaveStatus("正在保存…");
        try {
          await update(submitted.id, {
            title: submitted.title.trim() || "未命名笔记",
            content: submitted.content,
            categoryId: submitted.categoryId,
            format: submitted.format,
            tags: submitted.tags.split(/[,\s]+/).map((t) => t.trim()).filter(Boolean),
            expectedModified: base.modified,
          }, (saved) => {
            if (loaded.current?.id !== submitted.id) return;
            // 在 store 通知页面前确认新版本，避免自己的保存被当成外部修改。
            // 保留输入框原文，避免规范化标题/标签导致光标跳动或重复保存。
            const savedSnapshot = { ...submitted, modified: saved.modified };
            loaded.current = savedSnapshot;
            formDirty.current = !!draft.current && !sameForm(draft.current, savedSnapshot);
          });
          if (loaded.current?.id !== submitted.id) return true;
          setExternal(false);
          setConflict(null);
        } catch (e) {
          const msg = String(e);
          blocked.current = true;
          setSaveStatus("保存失败");
          setConflict(msg.includes("ERR_CONFLICT")
            ? msg.replace("ERR_CONFLICT:", "").trim()
            : `保存失败：${msg}`);
          return false;
        }
      }
      setSaveStatus("已自动保存");
      return true;
    };
    saving.current = task().finally(() => { saving.current = null; });
    return saving.current;
  }, [update]);
  useEffect(() => { refresh(); refreshCategories(); }, [refresh, refreshCategories]);
  // 先算脏状态，「重新载入」的判断才能用到本次渲染之前的结论
  useEffect(() => {
    const base = loaded.current;
    draft.current = base ? { ...base, title, content, categoryId, format, tags: tagsInput } : null;
    formDirty.current = !!base && !!draft.current && !sameForm(draft.current, base);
  }, [title, content, categoryId, format, tagsInput]);
  useEffect(() => {
    if (!note) {
      loaded.current = null;
      draft.current = null;
      formDirty.current = false;
      blocked.current = false;
      setConflict(null);
      setExternal(false);
      setTitle(""); setContent(""); setCategoryId(null); setFormat("markdown"); setTagsInput("");
      return;
    }
    // 自己保存的响应不重新填充表单，保留期间的新输入和光标位置。
    if (loaded.current?.id === note.id && loaded.current.modified === note.modified) return;
    // 同一篇笔记的磁盘内容被外部改了：本地有未保存改动时不要覆盖，交给用户决定
    if (loaded.current?.id === note.id && formDirty.current) {
      setExternal(true);
      blocked.current = true;
      setSaveStatus("自动保存已暂停");
      return;
    }
    loaded.current = snapshotOf(note);
    draft.current = loaded.current;
    formDirty.current = false;
    blocked.current = false;
    setConflict(null);
    setSaveStatus("已自动保存");
    setTitle(note.title);
    setContent(note.content);
    setCategoryId(note.categoryId);
    setFormat(note.format);
    setTagsInput(note.tags.join(", "));
    setExternal(false);
  }, [note?.id, note?.modified, reloadTick]);
  useEffect(() => {
    if (blocked.current) return;
    if (!formDirty.current) {
      if (!saving.current) setSaveStatus("已自动保存");
      return;
    }
    setSaveStatus("等待自动保存…");
    timer.current = setTimeout(() => { void handleSave(); }, 600);
    return () => clearTimeout(timer.current);
  }, [title, content, categoryId, format, tagsInput, handleSave]);
  useEffect(() => {
    const flush = () => { void handleSave(); };
    const onVisibility = () => { if (document.hidden) flush(); };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [handleSave]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); setFocused(false); setCollapsed(false);
        requestAnimationFrame(() => search.current?.focus());
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault(); void createDocument(null);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!external) blocked.current = false;
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, external]);
  async function handleSelect(id: string) {
    if (id !== currentId && await handleSave()) select(id);
    if (document.documentElement.classList.contains("ios-mobile")) setCollapsed(true);
  }
  /** 丢弃本地改动，重新读取磁盘上的最新内容 */
  async function handleReload() {
    clearTimeout(timer.current);
    if (saving.current) await saving.current;
    // 先清快照，让「表单是否改动」重新算成干净状态
    loaded.current = null;
    draft.current = null;
    blocked.current = false;
    formDirty.current = false;
    setConflict(null);
    setExternal(false);
    setReloadTick((t) => t + 1);
    await refresh();
  }
  /** Agent 跑完可能改了 vault 里的文件，重新读一遍让它显示出来 */
  function handleAgentFinished(_run: AgentRun) {
    void refresh();
  }
  async function handleDelete() {
    if (!note) return;
    if (!confirm("确定删除这条笔记？")) return;
    clearTimeout(timer.current);
    if (saving.current) await saving.current;
    draft.current = null;
    loaded.current = null;
    await remove(note.id);
  }
  const placeholder = useMemo(() => {
    if (format === "markdown") return "# 标题\n\n开始用 Markdown 记录…";
    if (format === "todo") return "- [ ] 待办 1\n- [ ] 待办 2";
    return "在此输入纯文本…";
  }, [format]);
  return (
    <div className="arc-workspace notes-workspace flex h-full" onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        if (details) setDetails(false);
        else setFocused(false);
      }
    }}>
      {menu && <ArcMenu menu={menu} close={() => setMenu(undefined)} />}
      {!collapsed && !focused && <aside className="arc-sidebar" style={{ width }}
        onContextMenu={e => { if (!(e.target instanceof HTMLInputElement)) setMenu(popup(e, listActions())); }}>
        <div className="flex items-center gap-1 px-1 pb-2">
          <PlainButton className="arc-icon" title="收起侧边栏" onClick={() => setCollapsed(true)}><PanelLeft size={17}/></PlainButton>
          <strong className="flex-1 truncate text-sm">笔记空间</strong>
          <PlainButton className="arc-icon" title="更多操作" onClick={e => setMenu(popup(e,listActions()))}><Ellipsis size={17}/></PlainButton>
          <PlainButton className="arc-icon" title="新建文档" onClick={() => void createDocument(null)}><Plus size={18}/></PlainButton>
        </div>
        <label className="arc-search"><Search size={15}/><FieldInput ref={search} aria-label="搜索笔记" placeholder="搜索笔记" value={query} onChange={e => setQuery(e.target.value)} />
          {query ? <PlainButton title="清除" onClick={() => setQuery("")}><X size={14}/></PlainButton> : <kbd>Ctrl K</kbd>}</label>
        <ScrollArea className="min-h-0 flex-1">
          {favorites.length > 0 && <div className="arc-favorites">{favorites.map(n =>
            <PlainButton key={n.id} title={"收藏 · " + n.title} onClick={() => void handleSelect(n.id)} onContextMenu={e => setMenu(popup(e,noteActions(n)))}>
              <Star size={15} /><span className="w-full truncate">{n.title || "未命名笔记"}</span>
            </PlainButton>)}</div>}
          {pinned.length > 0 && <><div className="arc-label"><Pin size={12}/>置顶</div>{pinned.map(row)}</>}
          <div className="arc-label"><Layers size={13}/>文档<span className="ml-auto">{ordered.length}</span></div>
          {folders.map(f => {
            const notes = ordered.filter(n => (n.categoryId || "") === f.id && !pins.includes(n.id));
            const folded = !query && closed.includes(f.id);
            if (!notes.length && (query || !f.id)) return null;
            return <div key={f.id}>
              <PlainButton className="arc-file arc-folder" aria-expanded={!folded}
                onDragOver={e => { if (e.dataTransfer.types.includes("application/x-goldearth-note")) e.preventDefault(); }}
                onDrop={e => {
                  e.preventDefault();
                  const n = items.find(item => item.id === e.dataTransfer.getData("application/x-goldearth-note"));
                  if (n) void move(n, f.id || null).catch(err => alert(String(err)));
                }}
                onClick={() => setClosed(toggle(closed,f.id))} onContextMenu={e => setMenu(popup(e,listActions(f.id || null)))}>
                <ChevronRight size={13} className={folded ? "" : "rotate-90"}/><Folder size={15}/>
                <span className="min-w-0 flex-1 truncate text-left">{f.name}</span><small>{notes.length}</small>
              </PlainButton>
              {!folded && <div className="pl-3">{notes.map(row)}</div>}
            </div>;
          })}
          {ordered.filter(n => n.categoryId && !categories.some(c => c.id === n.categoryId) && !pins.includes(n.id)).map(row)}
          {!ordered.length && <p className="p-3 text-xs text-muted-foreground">{query ? "没有匹配的笔记" : "点击 + 新建文档"}</p>}
        </ScrollArea>
        <PlainButton className="arc-file" onClick={() => void createDocument(null)}><FilePlus2 size={16}/>新建文档</PlainButton>
        <div className="arc-resize" role="separator" aria-label="调整侧边栏宽度" tabIndex={0}
          onDoubleClick={() => setWidth(224)}
          onKeyDown={e => { if (e.key.startsWith("Arrow")) setWidth(Math.min(340, Math.max(160, width + (e.key === "ArrowLeft" ? -12 : 12)))); }}
          onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(Math.max(160, Math.min(340, e.clientX - e.currentTarget.parentElement!.getBoundingClientRect().left))); }} />
      </aside>}
      <section className={"arc-sheet flex min-h-0 min-w-0 flex-1 flex-col bg-background " +
        (focused && note ? "fixed inset-0 z-40" : "")}>
        {collapsed && !note && <PlainButton className="arc-icon" title="展开侧边栏" onClick={() => setCollapsed(false)}><PanelLeft size={17}/></PlainButton>}
        {!note ? (
          <div className="m-auto flex flex-col items-center gap-4 text-sm text-muted-foreground">
            <FileText size={35} strokeWidth={1.3}/>选择一篇笔记，或开始写作
            <Button onClick={() => void createDocument(null)}><Plus size={16}/>新建文档</Button>
          </div>
        ) : (
          <>
            <div className="arc-top">
              {collapsed && !focused && <PlainButton className="arc-icon" title="展开侧边栏" onClick={() => setCollapsed(false)}><PanelLeft size={17}/></PlainButton>}
              <PlainButton className="arc-icon" aria-label="笔记属性" title="笔记属性" aria-expanded={details} onClick={() => setDetails(!details)}><SlidersHorizontal size={16}/></PlainButton>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{categories.find(c => c.id === categoryId)?.name || "未分类"}　/　{title || "未命名笔记"}</span>
              <PlainButton className="arc-icon" title="保存 (Ctrl S)" onClick={() => { if (!external) blocked.current = false; void handleSave(); }}><Save size={16}/></PlainButton>
              {!focused && <PlainButton className="arc-icon" aria-pressed={chatOpen} title="助手" onClick={() => { setSideId(undefined); setChatOpen(!chatOpen); setRequest(undefined); }}><Bot size={17}/></PlainButton>}
              <PlainButton className="arc-icon" title={focused ? "退出专注 (Esc)" : "专注写作"} aria-label={focused ? "退出专注" : "专注写作"}
                onClick={() => { setDetails(false); setFocused(!focused); }}>
                {focused ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </PlainButton>
              <PlainButton className="arc-icon" title="文档菜单" onClick={e => setMenu(popup(e,noteActions(note)))}><Ellipsis size={18}/></PlainButton>
            </div>
            <div hidden={!details} className={details ? "flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2" : ""}>
              <FieldSelect value={categoryId ?? "__none__"} onValueChange={(v) => setCategoryId(v === "__none__" ? null : v)} className="h-8 w-40 shrink-0" placeholder="选择分类" >
                  <option value="__none__">未分类</option>
                  {categories.map((c) => (<option key={c.id} value={c.id}>{c.icon} {c.name}</option>))}
                </FieldSelect>
              <FieldSelect value={format} onValueChange={(v) => setFormat(v as NoteFormat)} className="h-8 w-28 shrink-0" >
                  <option value="markdown">Markdown</option>
                  <option value="plain">纯文本</option>
                  <option value="todo">待办</option>
                </FieldSelect>
              <Input className="h-8 w-36 shrink-0" value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} placeholder="标签（逗号分隔）" />
              <Button size="icon" variant="ghost" className="shrink-0" onClick={() => handleDelete()} aria-label="删除"><Trash2 className="h-4 w-4 text-destructive" /></Button>
            </div>
            <Input onKeyDown={e => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              const sheet = e.currentTarget.closest("section");
              const live = sheet?.querySelector<HTMLElement>(".arc-prose");
              if (live) live.focus();
              else sheet?.querySelector<HTMLTextAreaElement>("textarea:not([hidden])")?.focus();
            }} ref={titleRef} aria-label="笔记标题" className="mx-auto h-14 w-full max-w-[840px] shrink-0 rounded-none border-0 bg-transparent px-6 text-xl font-semibold shadow-none focus-visible:ring-0 focus-visible:ring-offset-0" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题" />
            {conflict && (
              <div className="flex items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive">
                <span className="flex-1">{conflict}</span>
                <Button size="sm" variant="outline" onClick={() => void handleReload()}>重新载入</Button>
              </div>
            )}
            {external && (
              <div className="flex items-center gap-2 border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
                <span className="flex-1">磁盘上的笔记已更改，你本地还有未保存的改动。</span>
                <Button size="sm" variant="outline" onClick={() => void handleReload()}>放弃本地改动并载入</Button>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {format === "markdown" ? (
                <MarkdownEditor key={note.id} title={title} onAssist={text => {
                  setRequest({text}); setSideId(undefined); setFocused(false); setChatOpen(true);
                }} value={content} onChange={setContent} placeholder={placeholder} />
              ) : (
                <Textarea
                  className="h-full min-h-0 flex-1 resize-none mx-auto max-w-[840px] rounded-none border-0 px-6 py-4 text-base leading-8 focus-visible:ring-0"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder={placeholder}
                />
              )}
            </div>
            <footer className="flex justify-between border-t px-4 py-2 text-xs text-muted-foreground"><span role="status">{saveStatus}</span><span>{content.replace(/\s/g, "").length} 字符 · {content.split("\n").length} 行</span></footer>
          </>
        )}
      </section>
      {side && !focused && note && <aside className="arc-sheet arc flex min-w-0 flex-1 flex-col bg-background">
        <div className="arc-top"><FileText size={16}/><span className="flex-1 truncate text-sm">{side.title}</span>
          <PlainButton title="切换到此文档" className="arc-icon" onClick={async () => { if (await handleSave()) { setSideId(note.id); select(side.id); } }}><Columns2 size={16}/></PlainButton>
          <PlainButton title="关闭分屏" className="arc-icon" onClick={() => setSideId(undefined)}><X size={16}/></PlainButton>
        </div>
        <article className="w-full">{side.format === "markdown" ? <ReactMarkdown rehypePlugins={[arcMarks]} remarkPlugins={[remarkGfm]}>{side.content}</ReactMarkdown> : <div className="whitespace-pre-wrap">{side.content}</div>}</article>
      </aside>}
      {chatOpen && (
        <aside className="w-[clamp(11rem,30%,23.75rem)] shrink-0 border-l">
          {note ? (
            <NoteAgentChat request={request} note={note} content={content} onFinished={handleAgentFinished} />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
              先从左边选一篇笔记，再和 agent 对话。
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
