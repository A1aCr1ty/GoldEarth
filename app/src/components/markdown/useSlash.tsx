import { PlainButton } from "@/components/ui/fields";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import {
  Heading1, Heading2, Heading3, Heading4, Heading5, Heading6, ListOrdered, List, ListChecks,
  SquareCode, TextQuote, Lightbulb, Minus, Table, SquareChevronRight, Columns2, Sigma, Link,
  Image, Shapes, Database, ChevronRight, FileText, Workflow, type LucideIcon,
} from "lucide-react";
import { slashRange, suggestions, type SlashCommand } from "./slash";

const icons: Record<string,LucideIcon> = {
  一级标题:Heading1, 二级标题:Heading2, 三级标题:Heading3, 四级标题:Heading4, 五级标题:Heading5, 六级标题:Heading6,
  有序列表:ListOrdered, 无序列表:List, 待办事项:ListChecks, 代码块:SquareCode, 引用:TextQuote,
  高亮块:Lightbulb, 分隔线:Minus, 表格:Table, 折叠块:SquareChevronRight, 分栏:Columns2,
  公式:Sigma, 链接到文档:Link, 媒体与文档:Image, 图表与白板:Shapes, 数据库:Database, 图片:Image, 链接:Link,
};
type Session = { editor: Editor; from: number; to: number; query: string; index: number; child?: number };
export function useSlash(insert: (item: SlashCommand, from: number, to: number) => void) {
  const [session, render] = useState<Session>();
  const current = useRef<Session>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);

  function set(next?: Session) {

    current.current = next;
    render(next);
  }
  function close() { if (current.current) set(); }

  function update(editor: Editor, fresh = false) {
    const { $from, empty } = editor.state.selection;
    if (!empty || !["paragraph","heading"].includes($from.parent.type.name)) return close();
    const range = slashRange($from.parent.textContent,$from.parentOffset);
    if (!range || (!fresh && current.current?.from !== $from.start()+range.from)) return close();
    set({ editor, from:$from.start()+range.from, to:$from.pos, query:range.query, index:0 });
  }
  function choose(item: SlashCommand, index: number) {
    const s = current.current;
    if (!s) return;
    if (item.children) return set({...s,index,child:0});
    close();
    if (s.editor.state.selection.from === s.to) insert(item,s.from,s.to);
  }
  function key(e: KeyboardEvent) {
    const s = current.current;
    if (!s || e.isComposing || e.keyCode === 229 || s.editor.view.composing) return false;
    const list = suggestions(s.query);
    const item = list[s.index];
    const k = e.key;
    if (e.ctrlKey || e.metaKey || ["Home","End","PageUp","PageDown"].includes(k)) { close(); return false; }
    if (!["Escape","ArrowLeft","ArrowRight","ArrowDown","ArrowUp","Tab","Enter"].includes(k)) return false;
    if (!item && k !== "Escape") { close(); return false; }
    e.preventDefault(); e.stopPropagation();
    if (s.child !== undefined && item?.children) {
      const n = item.children.length;
      if (k === "Escape" || k === "ArrowLeft") set({...s,child:undefined});
      else if (k === "Enter" || k === "Tab") choose(item.children[s.child],s.child);
      else if (k !== "ArrowRight") set({...s,child:(s.child+(k==="ArrowDown"?1:-1)+n)%n});
    } else if (k === "Escape") close();
    else if (k === "Enter" || k === "Tab" || (k === "ArrowRight" && item.children)) choose(item,s.index);
    else {
      const grid = !s.query && s.index < 12;
      let i = s.index + (k === "ArrowDown" || k === "ArrowRight" ? 1 : -1);
      if (grid && k === "ArrowDown") i = s.index < 6 ? s.index+6 : 12;
      if (grid && k === "ArrowUp") i = s.index < 6 ? list.length-1 : s.index-6;
      set({...s,index:(i+list.length)%list.length});
    }
    return true;
  }

  useLayoutEffect(() => {
    const node = panel.current;
    if (!session || !node) return;
    const { editor,to } = session;
    function place() {
      if (!node || editor.isDestroyed || to > editor.state.doc.content.size) return;
      const {left,top,bottom} = editor.view.coordsAtPos(to);
      const down = innerHeight-bottom-12;
      const above = down < node.scrollHeight && top > down;
      node.style.maxHeight = Math.max(60,above ? top-12 : down)+"px";
      node.style.left = Math.max(8,Math.min(left,innerWidth-node.offsetWidth-8))+"px";
      node.style.top = Math.max(6,above ? top-node.offsetHeight-5 : bottom+5)+"px";
      const child = sub.current;
      if (child) {
        const rect = node.getBoundingClientRect();
        const row = node.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
        const x = rect.right+child.offsetWidth+8 < innerWidth ? rect.right-3 : rect.left-child.offsetWidth+3;
        child.style.left = Math.max(8,x)+"px";
        child.style.top = Math.max(8,Math.min(row.top-8,innerHeight-child.offsetHeight-8))+"px";
      }
    }
    place();
    for (const box of [node,sub.current]) {
      const active = box?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!box || !active) continue;
      if (active.offsetTop < box.scrollTop) box.scrollTop = active.offsetTop;
      if (active.offsetTop+active.offsetHeight > box.scrollTop+box.clientHeight)
        box.scrollTop = active.offsetTop+active.offsetHeight-box.clientHeight;
    }
    const outside = (e: Event) => { if (!node.contains(e.target as Node) && !sub.current?.contains(e.target as Node)) close(); };
    window.addEventListener("pointerdown",outside,true);
    window.addEventListener("resize",place);
    window.addEventListener("scroll",place,true);
    editor.on("blur",close);
    return () => {
      window.removeEventListener("pointerdown",outside,true);
      window.removeEventListener("resize",place);
      window.removeEventListener("scroll",place,true);
      editor.off("blur",close);

    };
  },[session]);

  if (!session) return { update,key,close,view:null,position:undefined };
  const items = suggestions(session.query);
  const children = session.child !== undefined ? items[session.index]?.children : undefined;
  function button(item: SlashCommand, index: number, nested = false) {
    const s = session!;
    const iconOnly = !nested && !s.query && index < 12;
    const Icon = icons[item.label] || (item.before.startsWith("```") ? Workflow : FileText);
    const hint = item.label === "公式" ? "$$" : item.label === "链接到文档" ? "[[" : "";
    return <PlainButton key={item.label} type="button" tabIndex={-1} role="option"
      aria-label={item.label} title={iconOnly ? item.label : undefined}
      aria-selected={(nested ? s.child : s.index) === index} data-command={item.label}
      onClick={() => choose(item,index)}
      onMouseEnter={() => {
        if (nested) { if (s.child !== index) set({...s,child:index}); return; }
        if (s.index !== index || (item.children && s.child === undefined))
          set({...s,index,child:item.children ? 0 : undefined});
      }}>
      <Icon/>{!iconOnly && <><span>{item.label}</span>{item.children ? <ChevronRight/> : hint && <kbd>{hint}</kbd>}</>}
    </PlainButton>;
  }
  const view = createPortal(<>
    <div className="arc-popup arc-slash" ref={panel} role="listbox" aria-label="插入命令" onMouseDown={e => e.preventDefault()}>
      {session.query ? items.map((item,i) => button(item,i)) : <>
        <div className="slash-grid">{items.slice(0,12).map((item,i) => button(item,i))}</div>
        <hr/>{items.slice(12,17).map((item,i) => button(item,i+12))}
        <hr/>{items.slice(17).map((item,i) => button(item,i+17))}
      </>}
      {!items.length && <p className="p-3 text-sm">没有匹配的命令，按 Esc 继续输入</p>}
    </div>
    {children && <div ref={sub} role="listbox" aria-label={items[session.index].label} className="arc-popup arc-slash slash-sub"
      onMouseDown={e => e.preventDefault()}>{children.map((item,i) => button(item,i,true))}</div>}
  </>,document.body);
  return {update,key,close,view,position:session.from};
}
