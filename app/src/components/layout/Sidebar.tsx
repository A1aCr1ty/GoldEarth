import { PlainButton } from "@/components/ui/fields";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink as MenuItem, TextInput, Tooltip, ActionIcon } from "@mantine/core";
import { NavLink, useNavigate } from "react-router-dom";
import { Globe2, ChevronRight, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  NAV_TREE, SIDEBAR_COLLAPSED_KEY, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_KEYBOARD_STEP,
  SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_OPEN_KEY, SIDEBAR_RAIL_WIDTH, SIDEBAR_WIDTH_KEY,
  SidebarIconName, SidebarLeaf, SidebarNode, clampSidebarWidth,
  containsRoute, isGroup, readOpenGroups, readSidebarCollapsed, readSidebarWidth, resolveOpen,
  writeJson,
} from "@/lib/sidebar";
import {
  Martini, ChefHat, Dumbbell, Bot, BookOpen, Building2, Car, Compass, FileText, FolderTree, Gem, LayoutDashboard,
  Network, Settings as SettingsIcon, Tags, TrendingUp, CircleDot, Music2, Wallet, Clapperboard,
} from "lucide-react";

const ICONS: Record<SidebarIconName, typeof Compass> = {
  dashboard: LayoutDashboard,
  compass: Compass,
  tags: Tags,
  building: Building2,
  car: Car,
  gem: Gem,
  trending: TrendingUp,
  book: BookOpen,
  search: Search,
  note: FileText,
  folder: FolderTree,
  network: Network,
  bot: Bot,
  settings: SettingsIcon,
  basketball: CircleDot,
  music: Music2,
  account: Wallet,
  cocktail: Martini,
  recipe: ChefHat,
  workout: Dumbbell,
  video: Clapperboard,
};

function searchPages(nodes: SidebarNode[], query: string): SidebarLeaf[] {
  return nodes.flatMap(node => isGroup(node)
    ? searchPages(node.children, query)
    : [node].filter(page => [page.label, page.hint, page.to].join(" ").toLowerCase().includes(query)));
}

export function Sidebar() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const query = search.trim().toLowerCase();
  const results = useMemo(() => (query ? searchPages(NAV_TREE, query) : []), [query]);
  const [width, setWidth] = useState(() => readSidebarWidth(window.localStorage));
  const [collapsed, setCollapsed] = useState(() => readSidebarCollapsed(window.localStorage));
  const [resizing, setResizing] = useState(false);
  const [openGroups, setOpenGroups] = useState<string[]>(() => readOpenGroups(window.localStorage));
  const [pathname, setPathname] = useState(() => window.location.hash.slice(1) || "/home");
  const asideRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const pendingSearchFocus = useRef(false);

  const focusPageSearch = useCallback(() => {
    setCollapsed((prev) => {
      if (prev) {
        writeJson(window.localStorage, SIDEBAR_COLLAPSED_KEY, false);
        pendingSearchFocus.current = true;
      }
      return prev ? false : prev;
    });
    window.requestAnimationFrame(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    });
  }, []);

  useEffect(() => {
    if (!collapsed && pendingSearchFocus.current) {
      pendingSearchFocus.current = false;
      searchRef.current?.focus();
    }
  }, [collapsed]);

  // "/" 快速聚焦页面搜索（输入框或弹窗内不抢占），方便一键跳到任意页面
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== "/" || document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      focusPageSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusPageSearch]);

  useEffect(() => {
    const sync = () => setPathname(window.location.hash.slice(1) || "/home");
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const toggleGroup = useCallback((id: string) => {
    setOpenGroups((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      writeJson(window.localStorage, SIDEBAR_OPEN_KEY, next);
      return next;
    });
  }, []);

  const openSet = useMemo(
    () => resolveOpen(NAV_TREE, pathname, openGroups),
    [pathname, openGroups]
  );

  const effectiveWidth = collapsed ? SIDEBAR_RAIL_WIDTH : width;

  const startResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setResizing(true);

    let frame = 0;
    let latestX = startX;
    const apply = () => {
      frame = 0;
      const next = clampSidebarWidth(startWidth + (latestX - startX));
      setWidth(next);
    };
    const onMove = (e: PointerEvent) => {
      latestX = e.clientX;
      if (frame === 0) frame = window.requestAnimationFrame(apply);
    };
    const finish = () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      setResizing(false);
      setWidth((current) => {
        writeJson(window.localStorage, SIDEBAR_WIDTH_KEY, current);
        return current;
      });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      target.releasePointerCapture?.(event.pointerId);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }, [width]);

  const onHandleDoubleClick = useCallback(() => {
    setWidth(SIDEBAR_DEFAULT_WIDTH);
    writeJson(window.localStorage, SIDEBAR_WIDTH_KEY, SIDEBAR_DEFAULT_WIDTH);
  }, []);

  const onHandleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? -SIDEBAR_KEYBOARD_STEP : SIDEBAR_KEYBOARD_STEP;
    setWidth((prev) => {
      const next = clampSidebarWidth(prev + delta);
      writeJson(window.localStorage, SIDEBAR_WIDTH_KEY, next);
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      writeJson(window.localStorage, SIDEBAR_COLLAPSED_KEY, next);
      return next;
    });
  }, []);

  const renderLeaf = (leaf: SidebarLeaf, depth: number, highlighted = false) => {
    const Icon = leaf.icon ? ICONS[leaf.icon] : null;
    const icon = Icon ? <Icon size={16} strokeWidth={1.75} /> : null;
    if (collapsed) return (
      <Tooltip key={leaf.to} label={leaf.label} position="right" withArrow events={{ hover: true, focus: true, touch: false }}>
        <NavLink aria-label={leaf.label} to={leaf.to} className="menu-entry flex h-9 w-10 items-center justify-center">{icon}</NavLink>
      </Tooltip>
    );
    return (
      <MenuItem component={NavLink} key={leaf.to} to={leaf.to}
        title={leaf.hint ?? leaf.label} label={leaf.label} leftSection={icon}
        onClick={() => { setSearch(""); setActiveIndex(0); }}
        className={cn("menu-entry", highlighted && "menu-entry-highlighted")}
        style={{ paddingLeft: `${0.625 + depth * 0.875}rem`, paddingRight: "0.75rem" }}
        classNames={{ label: "truncate", body: "min-w-0" }} />
    );
  };

  const renderNode = (node: SidebarNode, depth: number): React.ReactElement => {
    if (!isGroup(node)) return renderLeaf(node, depth);
    const open = collapsed ? true : openSet.has(node.id);
    const active = containsRoute(node, pathname);

    if (collapsed) {
      return (
        <div key={node.id} className="flex flex-col items-center gap-1">
          {node.children.map((child) => renderNode(child, 0))}
        </div>
      );
    }

    const GroupIcon = node.icon ? ICONS[node.icon] : null;

    return (
      <div key={node.id} className={cn(depth === 0 && "pt-1 first:pt-0")}>
        <PlainButton
          type="button"
          onClick={() => toggleGroup(node.id)}
          aria-expanded={open}
          title={node.label}
          style={{ paddingLeft: `${0.625 + depth * 0.875}rem` }}
          className={cn(
            "menu-group-toggle flex w-full items-center gap-2 rounded-lg py-1.5 pr-2.5 text-xs font-medium transition-colors",
            active ? "text-foreground" : ""
          )}
        >
          {GroupIcon && <GroupIcon className="h-3.5 w-3.5 shrink-0 opacity-80" strokeWidth={1.8} />}
          <span className="min-w-0 flex-1 truncate tracking-wide">{node.label}</span>
          {active && !open && <span className="ml-auto mr-1 h-1.5 w-1.5 rounded-full bg-primary" />}
          <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-200", open && "rotate-90")} />
        </PlainButton>
        {open && <div className="mt-0.5 space-y-0.5">{node.children.map((child) => renderNode(child, depth + 1))}</div>}
      </div>
    );
  };

  const renderCollapsedTree = () => {
    const sections: { key: string; items: React.ReactNode[] }[] = [];
    NAV_TREE.forEach((node) => {
      const leaves: React.ReactNode[] = [];
      const collect = (n: SidebarNode) => {
        if (isGroup(n)) n.children.forEach(collect);
        else leaves.push(renderLeaf(n, 0));
      };
      collect(node);
      sections.push({ key: node.id, items: leaves });
    });
    return sections.map((section, index) => (
      <div key={section.key} className={cn("flex flex-col items-center gap-1", index > 0 && "mt-2 border-t border-border/60 pt-2")}>
        {section.items}
      </div>
    ));
  };

  return (
    <aside
      ref={asideRef}
      style={{ width: effectiveWidth }}
      className={cn(
        "workspace-nav relative flex shrink-0 flex-col border-r border-border/80 bg-card",
        resizing ? "select-none transition-none" : "transition-[width] duration-200 ease-out"
      )}
    >
      <div className={cn("flex shrink-0 items-center", collapsed ? "h-16 justify-center px-0" : "gap-2 px-4")}>
        {!collapsed && (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <Globe2 className="h-[1.125rem] w-[1.125rem]" strokeWidth={2} />
            </span>
            <span className="truncate text-[0.95rem] font-semibold tracking-tight">GoldEarth</span>
          </div>
        )}
        <ActionIcon variant="subtle" color="gray" size="sm"
          onClick={() => { setSearch(""); toggleCollapsed(); }}
          title={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          className="text-muted-foreground hover:text-foreground"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </ActionIcon>
      </div>
      {!collapsed && <div className="px-3 pb-2">
        <TextInput size="xs" radius="lg"
          aria-label="搜索页面" placeholder="搜索页面" leftSection={<Search size={14} />}
          value={search} ref={searchRef}
          onChange={e => { setSearch(e.currentTarget.value); setActiveIndex(0); }}
          onKeyDown={e => {
            if (e.key === "ArrowDown" && results.length) {
              e.preventDefault();
              setActiveIndex(i => (i + 1) % results.length);
            } else if (e.key === "ArrowUp" && results.length) {
              e.preventDefault();
              setActiveIndex(i => (i - 1 + results.length) % results.length);
            } else if (e.key === "Enter" && results.length) {
              e.preventDefault();
              const target = results[activeIndex] ?? results[0];
              navigate(target.to);
              setSearch("");
              setActiveIndex(0);
              searchRef.current?.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setSearch("");
              setActiveIndex(0);
              e.currentTarget.blur();
            }
          }}
          rightSection={search
            ? <ActionIcon size="xs" color="gray" variant="subtle" radius="xl" aria-label="清空搜索" onClick={() => { setSearch(""); setActiveIndex(0); }}><X size={12} /></ActionIcon>
            : <kbd className="rounded border border-border/80 bg-card px-1.5 py-0.5 font-sans text-[0.625rem] leading-none text-muted-foreground/80">/</kbd>}
          classNames={{ input: "border-transparent bg-sunken pl-8 pr-9 text-foreground placeholder:text-muted-foreground/75 focus:border-primary/50 focus:bg-card", section: "pointer-events-none data-[position=right]:pointer-events-auto" }}
        />
      </div>}
      <nav aria-label="主导航" className={cn("min-h-0 flex-1 space-y-1 overflow-y-auto", collapsed ? "p-1.5" : "px-2.5 pb-2")}>
        {query
          ? (results.length
            ? results.map((leaf, i) => renderLeaf(leaf, 0, i === activeIndex))
            : null)
          : collapsed
            ? renderCollapsedTree()
            : NAV_TREE.map(group => renderNode(group, 0))}
        {query && !results.length && <p role="status" className="px-2 py-4 text-center text-xs text-muted-foreground">没有匹配的页面</p>}
      </nav>
      {!collapsed && (
        <div className="flex items-center gap-2 border-t border-border/70 px-4 py-3 text-[0.6875rem] text-muted-foreground">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>本地优先 · 离线可用</span>
        </div>
      )}
      {!collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          aria-valuenow={width}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={onHandleDoubleClick}
          onKeyDown={onHandleKeyDown}
          title="拖动调整宽度，双击恢复默认"
          className={cn(
            "absolute right-0 top-0 h-full w-1.5 cursor-col-resize transition-colors focus-visible:outline-none",
            resizing ? "bg-primary/50" : "bg-transparent hover:bg-primary/30 focus-visible:bg-primary/30"
          )}
        />
      )}
    </aside>
  );
}
