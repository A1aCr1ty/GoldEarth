import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { PlainButton } from "@/components/ui/fields";
import { NAV_TREE, flattenNav, type SidebarIconName, type SidebarLeaf, type SidebarNode } from "@/lib/sidebar";
import { MOBILE_TABS, mobileActiveTab, mobileCanGoBack } from "@/lib/mobile";
import { setMobileLayoutPreference } from "@/lib/useMobileLayout";
import { cn } from "@/lib/utils";
import {
  Bot, BookOpen, Building2, Car, ChevronLeft, ChevronRight, CircleDot, Clapperboard, Compass,
  Dumbbell, FileText, FolderTree, Gem, Globe2, Home, LayoutDashboard, LayoutGrid, Link2,
  Martini, Monitor, Music2, Network, RefreshCw, Search, Settings as SettingsIcon, Tags,
  TrendingUp, Wallet, Wifi, WifiOff, X, ChefHat,
} from "lucide-react";

const ICONS: Record<SidebarIconName, typeof Compass> = {
  dashboard: LayoutDashboard, compass: Compass, tags: Tags, building: Building2, car: Car,
  gem: Gem, trending: TrendingUp, book: BookOpen, search: Search, note: FileText,
  folder: FolderTree, network: Network, bot: Bot, settings: SettingsIcon, basketball: CircleDot,
  music: Music2, account: Wallet, cocktail: Martini, recipe: ChefHat, workout: Dumbbell, video: Clapperboard,
};

interface BridgeSnapshot {
  hasBridge: boolean;
  connected: boolean;
  hostConnected: boolean;
  baseUrl: string;
}

interface MobileBridgeApi {
  baseUrl: string;
  connected?: boolean;
  hostConnected?: boolean;
  pair?: (serverUrl: string, code: string) => Promise<void>;
}

function readBridgeSnapshot(): BridgeSnapshot {
  const api = (window as unknown as { __GOLDEARTH_BRIDGE__?: MobileBridgeApi }).__GOLDEARTH_BRIDGE__;
  return api
    ? { hasBridge: true, connected: Boolean(api.connected), hostConnected: Boolean(api.hostConnected), baseUrl: api.baseUrl }
    : { hasBridge: false, connected: false, hostConnected: false, baseUrl: "" };
}

function collectLeaves(nodes: SidebarNode[]): SidebarLeaf[] {
  return nodes.flatMap(node => ("children" in node ? collectLeaves(node.children) : [node]));
}

const GROUPS = NAV_TREE.map(group => ({ id: group.id, label: group.label, leaves: collectLeaves(group.children) }));
const ALL_LEAVES = flattenNav(NAV_TREE);

export function MobileShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [focusSearch, setFocusSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [pairOpen, setPairOpen] = useState(false);
  const [pairServer, setPairServer] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [pairError, setPairError] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [bridge, setBridge] = useState<BridgeSnapshot>(readBridgeSnapshot);
  const searchRef = useRef<HTMLInputElement>(null);

  const pathname = location.pathname;
  const activeTab = mobileActiveTab(pathname);
  const title = pathname === "/home" ? "GoldEarth" : (ALL_LEAVES.find(item => item.to === pathname)?.label ?? "GoldEarth");

  useEffect(() => {
    const update = () => setBridge(readBridgeSnapshot());
    update();
    window.addEventListener("goldearth-bridge-status", update);
    const timer = window.setInterval(update, 3000);
    return () => {
      window.removeEventListener("goldearth-bridge-status", update);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    setPairError("");
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      if (focusSearch) searchRef.current?.focus();
    }, 80);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, focusSearch]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return ALL_LEAVES.filter(item => `${item.label} ${item.hint ?? ""} ${item.to}`.toLowerCase().includes(q));
  }, [query]);

  const openMenu = (withSearch: boolean) => {
    setFocusSearch(withSearch);
    setMenuOpen(true);
  };

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (mobileCanGoBack(idx)) navigate(-1);
    else navigate("/home", { replace: true });
  };

  const submitPair = async (e: React.FormEvent) => {
    e.preventDefault();
    const api = (window as unknown as { __GOLDEARTH_BRIDGE__?: MobileBridgeApi }).__GOLDEARTH_BRIDGE__;
    if (!api?.pair) {
      setPairError("当前页面未启用桥接配对");
      return;
    }
    setPairBusy(true);
    setPairError("");
    try {
      await api.pair(pairServer.trim(), pairCode.trim());
    } catch (err) {
      setPairError(String(err));
      setPairBusy(false);
    }
  };

  const leafIcon = (leaf: SidebarLeaf) => {
    const Icon = leaf.icon ? ICONS[leaf.icon] : FileText;
    return <Icon size={19} strokeWidth={1.8} />;
  };

  return (
    <>
      <header className="ios-topbar">
        <div className="ios-topbar-inner">
          <div className="flex min-w-0 flex-1 items-center">
            {!activeTab ? (
              <PlainButton type="button" className="ios-back-button" onClick={goBack} aria-label="返回上一页">
                <ChevronLeft size={24} strokeWidth={2} /><span>返回</span>
              </PlainButton>
            ) : (
              <span className="ios-brand-mark" aria-hidden="true">G</span>
            )}
          </div>
          <div className="min-w-0 text-center">
            <div className="truncate text-[1.0625rem] font-semibold leading-tight tracking-tight">{title}</div>
            {bridge.hasBridge && (
              <div className={cn("mt-0.5 flex items-center justify-center gap-1 text-[0.625rem]", bridge.hostConnected ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")}>
                <span className={cn("inline-block h-1.5 w-1.5 rounded-full", bridge.hostConnected ? "bg-emerald-500" : "bg-amber-500")} />
                {bridge.hostConnected ? "已连接电脑" : bridge.connected ? "电脑应用未连接" : "桥接离线"}
              </div>
            )}
          </div>
          <div className="flex flex-1 items-center justify-end gap-0.5">
            <PlainButton type="button" className="ios-icon-button" onClick={() => openMenu(true)} aria-label="搜索功能" title="搜索功能">
              <Search size={20} />
            </PlainButton>
            <PlainButton type="button" className="ios-icon-button relative" onClick={() => openMenu(false)} aria-label="全部功能与连接" title="全部功能">
              <LayoutGrid size={20} />
              {bridge.hasBridge && <span className={cn("absolute right-2 top-2 h-2 w-2 rounded-full ring-2 ring-background", bridge.hostConnected ? "bg-emerald-500" : "bg-amber-500")} />}
            </PlainButton>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>

      <nav className="ios-tabbar" aria-label="主导航">
        <div className="ios-tabbar-inner">
          {MOBILE_TABS.map(tab => {
            const Icon = tab.icon === "home" ? Home : tab.icon === "trending" ? TrendingUp : tab.icon === "note" ? FileText : Globe2;
            const selected = activeTab === tab.path && !menuOpen;
            return (
              <PlainButton key={tab.path} type="button" onClick={() => navigate(tab.path)} className={cn("ios-tab", selected && "is-active")} aria-current={selected ? "page" : undefined}>
                <Icon size={22} strokeWidth={selected ? 2.3 : 1.8} /><span>{tab.label}</span>
              </PlainButton>
            );
          })}
          <PlainButton type="button" onClick={() => openMenu(false)} className={cn("ios-tab", (menuOpen || !activeTab) && "is-active")} aria-current={!activeTab && !menuOpen ? "page" : undefined}>
            <LayoutGrid size={22} strokeWidth={1.8} /><span>全部</span>
          </PlainButton>
        </div>
      </nav>

      {menuOpen && (
        <div className="ios-sheet-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setMenuOpen(false); }}>
          <section className="ios-sheet" role="dialog" aria-modal="true" aria-label="全部功能">
            <div className="ios-sheet-handle" />
            <div className="flex shrink-0 items-center justify-between px-4 pb-2">
              <h2 className="text-lg font-semibold">全部功能</h2>
              <PlainButton type="button" className="ios-icon-button" onClick={() => setMenuOpen(false)} aria-label="关闭全部功能"><X size={21} /></PlainButton>
            </div>
            <div className="shrink-0 px-4 pb-2">
              <label className="flex items-center gap-2 rounded-xl bg-muted px-3 py-2">
                <Search size={18} className="shrink-0 text-muted-foreground" />
                <input ref={searchRef} className="ios-search-input" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索页面或功能" aria-label="搜索页面或功能" />
                {query && <PlainButton type="button" className="ios-icon-button !h-7 !w-7" onClick={() => setQuery("")} aria-label="清空搜索"><X size={16} /></PlainButton>}
              </label>
            </div>

            <div className="ios-sheet-scroll">
              {bridge.hasBridge && (
                <div className="mb-4 rounded-2xl border bg-muted/35 p-3.5">
                  <div className="flex items-start gap-3">
                    {bridge.hostConnected ? <Wifi className="mt-0.5 shrink-0 text-emerald-600" size={20} /> : <WifiOff className="mt-0.5 shrink-0 text-amber-600" size={20} />}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold">{bridge.hostConnected ? "电脑数据与 Agent 已连接" : "正在连接电脑端"}</div>
                      <p className="mt-1 break-all text-xs leading-5 text-muted-foreground">{bridge.baseUrl} · 需保持电脑端 GoldEarth 与桥接服务运行</p>
                    </div>
                    <PlainButton type="button" className="ios-small-button" onClick={() => window.location.reload()} title="重新连接">
                      <RefreshCw size={14} />重连
                    </PlainButton>
                  </div>
                  <div className="mt-2.5 border-t pt-2.5">
                    <PlainButton type="button" className="text-xs font-medium text-primary" onClick={() => { setPairOpen(!pairOpen); setPairServer(bridge.baseUrl); }}>
                      <Link2 size={13} className="mr-1 inline" />{pairOpen ? "收起配对设置" : "更换电脑或输入配对码"}
                    </PlainButton>
                    {pairOpen && (
                      <form onSubmit={e => void submitPair(e)} className="mt-2.5 space-y-2">
                        <input className="ios-form-input w-full rounded-lg border bg-background px-3 py-2 text-sm" value={pairServer} onChange={e => setPairServer(e.target.value)} placeholder="http://电脑IP:17890" aria-label="电脑服务地址" />
                        <div className="flex gap-2">
                          <input className="ios-form-input min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm" value={pairCode} onChange={e => setPairCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="6 位配对码" aria-label="6 位配对码" />
                          <PlainButton type="submit" disabled={pairBusy || pairCode.length !== 6 || !pairServer.trim()} className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                            {pairBusy ? "配对中…" : "配对"}
                          </PlainButton>
                        </div>
                        {pairError && <p className="text-xs text-destructive" role="alert">{pairError}</p>}
                      </form>
                    )}
                  </div>
                </div>
              )}

              {query.trim() ? (
                <div className="ios-list-group">
                  {filtered.map(leaf => (
                    <PlainButton key={leaf.to} type="button" className="ios-list-row" onClick={() => navigate(leaf.to)}>
                      <span className="ios-row-icon">{leafIcon(leaf)}</span><span className="min-w-0 flex-1 text-left"><span className="block font-medium">{leaf.label}</span>{leaf.hint && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{leaf.hint}</span>}</span><ChevronRight size={17} className="shrink-0 text-muted-foreground" />
                    </PlainButton>
                  ))}
                  {!filtered.length && <p className="p-6 text-center text-sm text-muted-foreground">没有找到匹配的功能</p>}
                </div>
              ) : (
                GROUPS.map(group => (
                  <div key={group.id} className="mb-4">
                    <div className="ios-group-title">{group.label}</div>
                    <div className="ios-list-group">
                      {group.leaves.map(leaf => (
                        <PlainButton key={leaf.to} type="button" className={cn("ios-list-row", pathname === leaf.to && "is-current")} onClick={() => navigate(leaf.to)}>
                          <span className="ios-row-icon">{leafIcon(leaf)}</span>
                          <span className="min-w-0 flex-1 text-left">{leaf.label}</span>
                          <ChevronRight size={17} className="shrink-0 text-muted-foreground/70" />
                        </PlainButton>
                      ))}
                    </div>
                  </div>
                ))
              )}

              <PlainButton type="button" className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl border py-2.5 text-xs text-muted-foreground" onClick={() => setMobileLayoutPreference("desktop")}>
                <Monitor size={15} /> 临时切换为桌面布局
              </PlainButton>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
