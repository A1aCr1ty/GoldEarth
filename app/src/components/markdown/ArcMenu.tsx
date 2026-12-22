import { PlainButton } from "@/components/ui/fields";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, type LucideIcon } from "lucide-react";
import "./workspace.css";

export type Action = {
  label: string; icon?: LucideIcon; hint?: string; disabled?: boolean; danger?: boolean;
  run?: () => unknown; children?: Actions; color?: string;
};
export type Actions = (Action | null)[];
export type Popup = { x: number; y: number; items: Actions; quick?: Action[] };

export function popup(event: MouseEvent, items: Actions, quick?: Action[]): Popup {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return event.type === "contextmenu"
    ? { x: event.clientX, y: event.clientY, items, quick }
    : { x: rect.left, y: rect.bottom + 5, items, quick };
}

export function ArcMenu({ menu, close }: { menu: Popup; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<Action>();
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(undefined);
  const timer = useRef<number>(undefined);
  const keyboard = useRef(false);
  function open(item: Action, row: HTMLButtonElement, focus: boolean) {
    clearTimeout(timer.current);
    anchor.current = row;
    keyboard.current = focus;
    setSub(item);
    if (focus && item === sub) panel.current?.querySelector("button")?.focus();
  }
  useLayoutEffect(() => {
    if (!panel.current || !anchor.current) return;
    const node = panel.current;
    const rect = anchor.current.getBoundingClientRect();
    const x = rect.right + node.offsetWidth < innerWidth - 8 ? rect.right : rect.left - node.offsetWidth;
    node.style.left = Math.max(8,x) + "px";
    node.style.top = Math.max(8,Math.min(rect.top - 6, innerHeight - node.offsetHeight - 8)) + "px";
    if (keyboard.current) node.focus();
  }, [sub]);
  const dismiss = useRef(close);
  dismiss.current = close;
  useLayoutEffect(() => {
    const node = ref.current!;
    const place = () => {
      node.style.left = Math.max(8, Math.min(menu.x, innerWidth - node.offsetWidth - 8)) + "px";
      node.style.top = Math.max(8, Math.min(menu.y, innerHeight - node.offsetHeight - 8)) + "px";
    };
    place();
    node.scrollTop = 0;
    node.focus({ preventScroll: true });
    const outside = (e: Event) => { if (!node.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) dismiss.current(); };
    const blur = () => dismiss.current();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", place);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", blur);
    };
  }, [menu]);

  function choose(item: Action) {
    if (item.children) return setSub(item);
    close();
    void Promise.resolve().then(item.run).catch(e => window.alert(String(e)));
  }
  function keys(e: React.KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation();
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = rows.findIndex(row => row === document.activeElement);
    if (e.key === "Escape" || e.key === "ArrowLeft") {
      e.preventDefault();
      if (sub) { setSub(undefined); anchor.current?.focus(); }
      else close();
    }
    if (e.key === "ArrowRight" && rows[index]?.hasAttribute("aria-haspopup")) rows[index].click();
    if (["ArrowDown","ArrowUp","Tab"].includes(e.key)) {
      e.preventDefault();
      const up = e.key === "ArrowUp" || e.shiftKey;
      rows[index < 0 ? (up ? rows.length-1 : 0) : (index + (up ? -1 : 1) + rows.length) % rows.length]?.focus();
    }
  }
  function list(items: Actions, nested = false) {
    return items.map((item,i) => item ?
      <PlainButton role="menuitem" key={i} disabled={item.disabled} data-danger={item.danger}
        aria-haspopup={item.children ? "menu" : undefined} aria-expanded={item.children ? item === sub : undefined}
        onPointerEnter={e => {
          clearTimeout(timer.current);
          if (nested) return;
          const row = e.currentTarget;
          timer.current = window.setTimeout(() => item.children ? open(item,row,false) : setSub(undefined), 180);
        }}
        onClick={e => item.children ? open(item,e.currentTarget,true) : choose(item)}>
        {item.icon ? <item.icon /> : <span className="arc-dot" style={{ background: item.color }} />}
        <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
        {item.hint && <kbd>{item.hint}</kbd>}{item.children && <ChevronRight />}
      </PlainButton> : <hr key={i} />);
  }
  function prevent(e: MouseEvent) { e.stopPropagation(); e.preventDefault(); }
  return createPortal(<>
    <div className="arc-popup" ref={ref} role="menu" tabIndex={-1} onScroll={() => setSub(undefined)}
      onContextMenu={prevent} onKeyDown={keys}>
      {menu.quick && <div className="arc-quick">{menu.quick.map(item =>
        <PlainButton key={item.label} role="menuitem" disabled={item.disabled} title={item.label} aria-label={item.label}
          onClick={() => choose(item)}>{item.icon && <item.icon />}</PlainButton>)}</div>}
      {list(menu.items)}
    </div>
    {sub?.children && <div className="arc-popup arc-sub" ref={panel} role="menu" tabIndex={-1} aria-label={sub.label}
      onPointerEnter={() => clearTimeout(timer.current)} onKeyDown={keys} onContextMenu={prevent}>
      {list(sub.children,true)}
    </div>}
  </>,document.body);
}
