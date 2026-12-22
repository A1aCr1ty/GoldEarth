import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { Bot, FileText, FolderTree, TrendingUp, type LucideIcon } from "lucide-react";
import { tauri } from "@/lib/tauri";

interface QuickLink {
  to: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  countKey?: "notes" | "categories";
}

const LINKS: QuickLink[] = [
  { to: "/stocks", label: "股票看板", hint: "实时行情 · K 线", icon: TrendingUp },
  { to: "/notes", label: "笔记", hint: "Markdown / 待办", icon: FileText, countKey: "notes" },
  { to: "/categories", label: "分类", hint: "整理事务", icon: FolderTree, countKey: "categories" },
  { to: "/agents", label: "Agent", hint: "本地 CLI 对话", icon: Bot },
];

export function QuickLinks({ onNavigate }: { onNavigate?: () => void }) {
  const [counts, setCounts] = useState<{ notes: number; categories: number } | null>(null);

  useEffect(() => {
    tauri
      .getStorageInfo()
      .then((info) => setCounts({ notes: info.totalNotes, categories: info.totalCategories }))
      .catch(() => {
        // 首页入口拿不到统计也不影响跳转
      });
  }, []);

  return (
    <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
      {LINKS.map(({ to, label, hint, icon: Icon, countKey }) => (
        <NavLink
          key={to}
          to={to}
          onClick={onNavigate}
          className="group flex items-center gap-3 rounded-xl border border-border/80 bg-background/40 px-3.5 py-3 text-sm transition-all hover:border-primary/35 hover:bg-primary/5"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="h-4 w-4" />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{label}</span>
            <span className="block truncate text-xs text-muted-foreground">{hintFor(hint, countKey, counts)}</span>
          </span>
        </NavLink>
      ))}
    </div>
  );
}

function hintFor(hint: string, countKey: QuickLink["countKey"], counts: { notes: number; categories: number } | null): string {
  if (!countKey || !counts) return hint;
  const value = counts[countKey];
  return countKey === "notes" ? `${value} 篇` : `${value} 个`;
}
