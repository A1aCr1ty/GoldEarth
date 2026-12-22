import { FieldInput, PlainButton } from "@/components/ui/fields";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Editor } from "@tiptap/core";
import { ArcMenu, popup, type Action, type Actions, type Popup } from "./ArcMenu";
import { useSlash } from "./useSlash";
import { slashHome, type SlashCommand } from "./slash";
import { loadArcMD, type Snapshot } from "./arc";
import { RichDocument } from "./RichDocument";
import { richExtensions, twoColumns } from "./richExtensions";
import { Trash2, ListTree, Wrench, Search, Columns2, ZoomIn, Download, Copy, Underline, Highlighter, RemoveFormatting, Palette, PaintBucket, MessageSquarePlus, Scissors, FileText, Clipboard, ClipboardType, Sparkles, Bookmark, SquarePlus, Sigma, Minus, Image as ImageIcon, Scan, Pencil, Settings2, ChevronUp, ChevronDown, X, Bold, Italic, Heading2, Quote, List, ListOrdered, ListChecks, Code, Link, Table, Undo2, Redo2, Strikethrough, SquareCode, Plus, GripVertical } from "lucide-react";
import "./editor.css";

type Props = { title:string; onAssist:(text:string)=>void; value:string; onChange:(v:string)=>void; placeholder?:string };
type Entry = {title:string; at:number; depth:number};
const empty = {undo:false,redo:false};

export function MarkdownEditor({value,onChange,title,onAssist}: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(undefined);
  const binding = useRef<RichDocument>(undefined);
  const [ready,setReady] = useState(false);
  const [attempt,retry] = useState(0);
  const [error,setError] = useState(false);
  const [state,setState] = useState(empty);
  const [menu,setMenu] = useState<Popup>();
  const [outline,setOutline] = useState(false);
  const [zoom,setZoom] = useState(100);
  const [page,setPage] = useState(792);
  const [toolbar,setToolbar] = useState(false);
  const [image,setImage] = useState("");
  const [find,setFind] = useState(false);
  const [keyword,setKeyword] = useState("");
  const [replacement,setReplacement] = useState("");
  const [notice,setNotice] = useState("");
  const [floating,setFloating] = useState<{x:number;y:number}>();
  const [gutter,setGutter] = useState<{x:number;y:number;pos:number}>();
  const slash = useSlash(insert);
  const callbacks = useRef({value,onChange,slash,history});
  callbacks.current = {value,onChange,slash,history};

  function publish(snapshot: Snapshot) {
    setState({undo:snapshot.undo,redo:snapshot.redo});
    setFloating(undefined);
    setGutter(undefined);
    const next = binding.current!.source;
    if (next !== callbacks.current.value) callbacks.current.onChange(next);
  }
  function history(direction:"undo"|"redo") {
    if (!binding.current || !state[direction]) return;
    slash.close();
    publish(binding.current.history(direction));
  }
  useEffect(() => {
    let active = true;
    loadArcMD().then(() => {
      if (!active || !mount.current) return;
      const instance = new Editor({
        element:mount.current,
        extensions:richExtensions(() => editor.current),
        content:callbacks.current.value,contentType:"markdown",injectCSS:false,
        editorProps:{
          attributes:{"aria-label":"笔记正文",role:"textbox","aria-multiline":"true",spellcheck:"false",class:"arc-prose"},
          handleKeyDown(view,e) {
            if (e.isComposing || view.composing) return false;
            if (callbacks.current.slash.key(e)) return true;
            if ((e.ctrlKey || e.metaKey) && ["z","y"].includes(e.key.toLowerCase())) {
              e.preventDefault();
              callbacks.current.history(e.shiftKey || e.key.toLowerCase()==="y" ? "redo" : "undo");
              return true;
            }
            return false;
          },
          handleDOMEvents:{
            compositionend() {
              requestAnimationFrame(() => {
                if (active && editor.current) callbacks.current.slash.update(editor.current);
              });
              return false;
            },
          },
        },
        onTransaction({transaction}) {
          if (!transaction.docChanged && transaction.selectionSet) {
            binding.current?.selection();
            callbacks.current.slash.close();
          }
        },
        onUpdate({editor:ed,transaction}) {
          if (!binding.current) return;
          const result = binding.current.commit();
          if (result) publish(result);
          const ui = transaction.getMeta("uiEvent");
          if (ui === "paste" || ui === "drop") callbacks.current.slash.close();
          else if (!ed.view.composing) {
            const { $from } = ed.state.selection;
            const prefix = $from.parent.textContent.slice(0,$from.parentOffset);
            callbacks.current.slash.update(ed,/^\s*[/／]$/.test(prefix) && !transaction.getMeta("preventUpdate"));
          }
        },
      });
      editor.current = instance;
      binding.current = new RichDocument(instance,callbacks.current.value);
      setReady(true);
    }).catch(reason => { console.error(reason); if (active) setError(true); });
    return () => {
      active = false;
      binding.current?.close(); binding.current = undefined;
      editor.current?.destroy(); editor.current = undefined;
    };
  },[attempt]);
  useLayoutEffect(() => {
    const ed = editor.current;
    if (!ed || binding.current?.source === value) return;
    slash.close(); setMenu(undefined); setFloating(undefined);
    ed.commands.setContent(value,{contentType:"markdown",emitUpdate:false});
    binding.current?.close();
    binding.current = new RichDocument(ed,value);
    setState(empty);
  },[value]);
  useEffect(() => {
    if (!floating) return;
    const hide = (e:Event) => { if (!(e.target instanceof Element && e.target.closest(".arc-floating"))) setFloating(undefined); };
    window.addEventListener("pointerdown",hide,true);
    window.addEventListener("scroll",hide,true);
    window.addEventListener("keydown",hide,true);
    return () => {
      window.removeEventListener("pointerdown",hide,true);
      window.removeEventListener("scroll",hide,true);
      window.removeEventListener("keydown",hide,true);
    };
  },[floating]);

  const ed = editor.current;
  const headings:Entry[] = [], marks:Entry[] = [], matches:number[] = [];
  if (outline || keyword) ed?.state.doc.descendants((node,pos) => {
    if (node.type.name === "heading") headings.push({title:node.textContent || "未命名标题",depth:node.attrs.level,at:pos+1});
    if (node.type.name === "arcNote" && node.attrs.kind === "书签") marks.push({at:pos,title:node.attrs.label,depth:1});
    if (keyword && node.isText) {
      const str = node.text!;
      for (let i=str.indexOf(keyword); i!==-1; i=str.indexOf(keyword,i+keyword.length)) matches.push(pos+i);
    }
  });
  function locate(at:number,length=0) {
    ed?.chain().focus().setTextSelection({from:at,to:at+length}).scrollIntoView().run();
    if (!length) ed?.view.domAtPos(at).node.parentElement?.scrollIntoView({block:"nearest"});
  }
  function findNext(reverse=false) {
    if (!matches.length || !ed) return;
    const sel = ed.state.selection;
    const at = reverse ? [...matches].reverse().find(n => n < sel.from) ?? matches[matches.length-1]
      : matches.find(n => n >= sel.to) ?? matches[0];
    locate(at,keyword.length);
  }
  function replaceMatches(all:boolean) {
    if (!ed || !matches.length) return;
    const {from,to} = ed.state.selection;
    if (!all && (!matches.includes(from) || to-from !== keyword.length)) return findNext();
    const tr = ed.state.tr;
    for (const pos of all ? [...matches].reverse() : [from]) tr.insertText(replacement,pos,pos+keyword.length);
    ed.view.dispatch(tr);
  }
  function selected() {
    if (!ed) return "";
    const {from,to} = ed.state.selection;
    return ed.state.doc.textBetween(from,to,"\n");
  }
  function insert(item: SlashCommand, from:number, to:number) {
    if (!ed) return;
    const chain = ed.chain().focus().deleteRange({from,to});
    const label = item.label;
    if (/^H[1-6]$/.test(item.hint)) return chain.setHeading({level:Number(item.hint[1]) as 1|2|3|4|5|6}).run();
    switch (label) {
      case "正文": return chain.setParagraph().run();
      case "有序列表": return chain.toggleOrderedList().run();
      case "无序列表": return chain.toggleBulletList().run();
      case "待办事项": return chain.toggleTaskList().run();
      case "代码块": return chain.setCodeBlock().run();
      case "引用": return chain.toggleBlockquote().run();
      case "高亮块": return chain.toggleBlockquote().setHighlight().run();
      case "分隔线": return chain.setHorizontalRule().run();
      case "表格": return chain.insertTable({rows:3,cols:3,withHeaderRow:true}).run();
      case "折叠块": return chain.setDetails().run();
      case "分栏": return chain.insertContent(twoColumns()).setTextSelection(from+2).run();
      case "公式": {
        const latex = window.prompt("输入公式（LaTeX）","E=mc^2");
        if (latex?.trim()) chain.insertBlockMath({latex}).run();
        return;
      }
      case "图片": {
        const src = window.prompt("图片地址")?.trim();
        if (src) chain.setImage({src}).run();
        return;
      }
      case "链接到文档": {
        const name = window.prompt("文档名称")?.trim();
        if (name) chain.insertContent({type:"text",text:name,marks:[{type:"link",attrs:{href:encodeURIComponent(name)+".md"}}]}).run();
        return;
      }
      case "PDF 文档": case "EPUB 电子书": case "HTML 文档": case "链接": case "关联数据库视图": {
        const href = window.prompt(label+"地址")?.trim();
        if (href) chain.insertContent({type:"text",text:label,marks:[{type:"link",attrs:{href}}]}).run();
        return;
      }
      default: {
        const doc = ed.markdown!.parse(item.before+item.after);
        if (doc.content?.length) chain.insertContent(doc.content).run();
      }
    }
  }
  function runItem(label:string) {
    const item = slashHome.find(command => command.label === label);
    if (!ed || !item) return;
    const {from} = ed.state.selection;
    insert(item,from,from);
  }
  function link() {
    if (!ed) return;
    const href = window.prompt("链接地址",ed.getAttributes("link").href || "https://");
    if (href === null) return;
    const chain = ed.chain().focus().extendMarkRange("link");
    if (!href) chain.unsetLink().run();
    else if (ed.state.selection.empty && !ed.isActive("link")) chain.insertContent({type:"text",text:href,marks:[{type:"link",attrs:{href}}]}).run();
    else chain.setLink({href}).run();
  }
  function annotate(kind:string) {
    if (!ed) return;
    const label = kind === "书签" ? selected() || ed.state.selection.$from.parent.textContent.slice(0,24) || "空行" : window.prompt("添加批注");
    if (!label?.trim()) return;
    ed.chain().focus().insertContentAt(ed.state.selection.to,{type:"arcNote",attrs:{kind,label:label.replace(/--/g,"—").replace(/\n/g," ")}}).run();
    if (kind === "书签") setOutline(true);
  }
  const quick:Action[] = [
    {label:"加粗",icon:Bold,run:()=>ed?.chain().focus().toggleBold().run()},
    {label:"斜体",icon:Italic,run:()=>ed?.chain().focus().toggleItalic().run()},
    {label:"下划线",icon:Underline,run:()=>ed?.chain().focus().toggleUnderline().run()},
    {label:"删除线",icon:Strikethrough,run:()=>ed?.chain().focus().toggleStrike().run()},
    {label:"行内代码",icon:Code,run:()=>ed?.chain().focus().toggleCode().run()},
    {label:"高亮",icon:Highlighter,run:()=>ed?.chain().focus().toggleHighlight().run()},
    {label:"添加链接",icon:Link,run:link},
    {label:"清除样式",icon:RemoveFormatting,run:()=>ed?.chain().focus().unsetAllMarks().run()},
  ];
  const blocks:Action[] = [
    {label:"二级标题",icon:Heading2,run:()=>ed?.chain().focus().toggleHeading({level:2}).run()},
    {label:"引用",icon:Quote,run:()=>ed?.chain().focus().toggleBlockquote().run()},
    {label:"无序列表",icon:List,run:()=>ed?.chain().focus().toggleBulletList().run()},
    {label:"有序列表",icon:ListOrdered,run:()=>ed?.chain().focus().toggleOrderedList().run()},
    {label:"待办",icon:ListChecks,run:()=>ed?.chain().focus().toggleTaskList().run()},
    {label:"代码块",icon:SquareCode,run:()=>ed?.chain().focus().toggleCodeBlock().run()},
    {label:"表格",icon:Table,run:()=>runItem("表格")},
  ];
  function settings(): Actions {
    return [
      { label: outline ? "收起目录" : "显示目录", icon: ListTree, run: () => setOutline(!outline) },
      { label: toolbar ? "隐藏工具栏" : "显示工具栏", icon: Wrench, run: () => setToolbar(!toolbar) },
      { label: "查找与替换", icon: Search, hint: "Ctrl F", run: () => setFind(true) },
      null,
      { label: "页面宽度", icon: Columns2, children: [620,792,9999].map((w,i) => ({
        label: ["窄版","标准","全宽"][i], hint: page === w ? "✓" : "", run: () => setPage(w)
      })) },
      { label: "页面缩放", icon: ZoomIn, hint: zoom + "%", children: [80,90,100,110,125,150,175].map(z => ({
        label: z + "%", hint: z === zoom ? "✓" : "", run: () => setZoom(z)
      })) },
      null, { label: "复制全文", icon: Copy, run: () => navigator.clipboard.writeText(value) },
      { label: "导出 Markdown", icon: Download, run: () => {
        const url = URL.createObjectURL(new Blob([value], { type: "text/markdown" }));
        const a = document.createElement("a");
        a.href = url; a.download = (title || "笔记") + ".md"; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }},
    ];
  }
  function tableMenu():Actions {
    if (!ed) return [];
    function sort(direction:number) {
      if (!ed) return;
      const { $from } = ed.state.selection;
      let depth = $from.depth;
      while (depth && $from.node(depth).type.name !== "table") depth--;
      if (!depth) return;
      const table = $from.node(depth);
      const column = $from.index(depth+1);
      const rows = Array.from({length:table.childCount},(_,i)=>table.child(i));
      const header = rows.shift()!;
      rows.sort((a,b)=>direction*(a.maybeChild(column)?.textContent || "").localeCompare(b.maybeChild(column)?.textContent || "","zh-CN",{numeric:true}));
      ed.view.dispatch(ed.state.tr.replaceWith($from.before(depth),$from.after(depth),table.type.create(table.attrs,[header,...rows])));
    }
    return [
      {label:"在上方插入行",run:()=>ed.chain().focus().addRowBefore().run()},
      {label:"在下方插入行",run:()=>ed.chain().focus().addRowAfter().run()},
      {label:"在左侧插入列",run:()=>ed.chain().focus().addColumnBefore().run()},
      {label:"在右侧插入列",run:()=>ed.chain().focus().addColumnAfter().run()},null,
      {label:"按此列升序排序",run:()=>sort(1)},{label:"按此列降序排序",run:()=>sort(-1)},
      ...["left","center","right"].map((align,i)=>({label:["左对齐","居中对齐","右对齐"][i],run:()=>ed.chain().focus().setCellAttribute("align",align).run()})),
      null,{label:"删除行",danger:true,run:()=>ed.chain().focus().deleteRow().run()},
      {label:"删除列",danger:true,run:()=>ed.chain().focus().deleteColumn().run()},
      {label:"删除表格",danger:true,run:()=>ed.chain().focus().deleteTable().run()},
    ];
  }
  function bodyMenu(event:React.MouseEvent<HTMLElement>) {
    if (!ed) return;
    slash.close(); setFloating(undefined);
    const target = event.target as HTMLElement;
    const img = target.closest("img");
    if (img) {
      const pos = ed.view.posAtDOM(img.parentNode!,Array.from(img.parentNode!.childNodes).indexOf(img));
      ed.commands.setNodeSelection(pos);
      const src = img.getAttribute("src") || "";
      setMenu(popup(event,[
        {label:"放大查看",icon:ZoomIn,run:()=>setImage(src)},
        {label:"重新加载",run:()=>{img.src=src;}},
        {label:"调整显示大小",icon:Columns2,children:[0,64,120,240,400].map(w=>({label:w?w+" px":"原始尺寸",run:()=>{img.style.width=w?w+"px":"";}}))},
        {label:"复制图片地址",icon:Copy,run:()=>navigator.clipboard.writeText(src)},
        {label:"复制 Markdown",icon:FileText,run:()=>navigator.clipboard.writeText("!["+img.alt+"]("+src+")")},
        {label:"编辑链接与说明…",icon:Pencil,run:()=>{
          const url=window.prompt("图片地址",src);
          if (url) ed.chain().focus().updateAttributes("image",{src:url,alt:window.prompt("图片说明",img.alt) ?? img.alt}).run();
        }},
        {label:"删除图片",icon:Trash2,danger:true,run:()=>ed.chain().focus().deleteSelection().run()},
      ])); return;
    }
    if (target.closest("td,th")) {
      const at=ed.view.posAtCoords({left:event.clientX,top:event.clientY});
      if (at) ed.commands.setTextSelection(at.pos);
      setMenu(popup(event,tableMenu(),quick)); return;
    }
    const text = selected();
    const {from,to} = ed.state.selection;
    const md = () => ed.markdown!.serialize({type:"doc",content:ed.state.doc.slice(from,to).content.toJSON()});
    const colors = (bg:boolean) => [
      {label:"默认",run:()=>bg ? ed.chain().focus().unsetBackgroundColor().run() : ed.chain().focus().unsetColor().run()},
      ...["#e05252","#d48324","#20a579","#4080d7","#9361cf","#858891"].map((color,i)=>({
        label:["红色","橙色","绿色","蓝色","紫色","灰色"][i],color,
        run:()=>bg ? ed.chain().focus().setBackgroundColor(color).run() : ed.chain().focus().setColor(color).run()
      }))
    ];
    async function paste(plain:boolean) {
      if (!ed) return;
      const before=ed.state.doc;
      try {
        const data=await navigator.clipboard.readText();
        if (data && !ed.isDestroyed && before===ed.state.doc) {
          if (plain) ed.view.dispatch(ed.state.tr.insertText(data,from,to));
          else ed.chain().focus().insertContentAt({from,to},ed.markdown!.parse(data).content || []).run();
        }
      } catch { setNotice("剪贴板读取受限，请按 Ctrl V 粘贴"); }
    }
    const items:Actions=[
      {label:"文字颜色",icon:Palette,children:colors(false)},
      {label:"背景颜色",icon:PaintBucket,children:colors(true)},
      {label:"添加批注",icon:MessageSquarePlus,hint:"Ctrl Alt C",run:()=>annotate("批注")},null,
      {label:"剪切",icon:Scissors,hint:"Ctrl X",disabled:!text,run:async()=>{
        const before=ed.state.doc;
        await navigator.clipboard.writeText(md());
        if (!ed.isDestroyed && before===ed.state.doc) ed.chain().focus().deleteRange({from,to}).run();
      }},
      {label:"复制",icon:Copy,hint:"Ctrl C",disabled:!text,run:()=>navigator.clipboard.writeText(md())},
      {label:"复制为纯文本",icon:FileText,disabled:!text,run:()=>navigator.clipboard.writeText(text)},
      {label:"粘贴",icon:Clipboard,hint:"Ctrl V",run:()=>paste(false)},
      {label:"粘贴为纯文本",icon:ClipboardType,hint:"Ctrl ⇧ V",run:()=>paste(true)},null,
      {label:"交给助手",icon:Sparkles,children:["润色选区","改写表达","翻译选区","总结选区","向助手提问"].map(label=>({
        label,disabled:!text && label!=="向助手提问",run:()=>onAssist(label+"：\n"+text)
      }))},
      {label:"添加书签",icon:Bookmark,run:()=>annotate("书签")},
      {label:"转换为",icon:Heading2,children:[
        {label:"正文",run:()=>ed.chain().focus().clearNodes().run()},
        ...["一","二","三","四","五","六"].map((n,i)=>({label:n+"级标题",run:()=>ed.chain().focus().setHeading({level:i+1 as 1|2|3|4|5|6}).run()})),
        ...blocks.slice(1,6)
      ]},
      {label:"插入元素",icon:SquarePlus,children:[
        ...blocks.slice(1),
        {label:"公式",icon:Sigma,run:()=>runItem("公式")},
        {label:"高亮块",icon:Highlighter,run:()=>runItem("高亮块")},
        {label:"分隔线",icon:Minus,run:()=>runItem("分隔线")},
        {label:"图片",icon:ImageIcon,run:()=>insert(slashHome[17].children![0],from,to)},
        {label:"折叠块",run:()=>runItem("折叠块")},{label:"分栏",run:()=>runItem("分栏")},
      ]},
      {label:"全选",icon:Scan,hint:"Ctrl A",run:()=>ed.chain().focus().selectAll().run()},null,
      {label:"撤销",icon:Undo2,hint:"Ctrl Z",disabled:!state.undo,run:()=>history("undo")},
      {label:"重做",icon:Redo2,hint:"Ctrl Y",disabled:!state.redo,run:()=>history("redo")},
    ];
    if (ed.isActive("link")) items.unshift({label:"复制链接",icon:Link,run:()=>navigator.clipboard.writeText(ed.getAttributes("link").href)});
    if (ed.isActive("arcNote")) items.unshift({label:"移除标记",icon:Trash2,run:()=>ed.chain().focus().deleteSelection().run()});
    setMenu(popup(event,items,quick));
  }
  function actionButton(item:Action) {
    return <PlainButton key={item.label} title={item.label} aria-label={item.label} onMouseDown={e=>e.preventDefault()}
      onClick={()=>{setFloating(undefined);item.run?.();}}>{item.icon && <item.icon size={16}/>}</PlainButton>;
  }
  useLayoutEffect(() => {
    if (!ed || slash.position === undefined || !mount.current) return;
    const point = ed.state.doc.resolve(slash.position);
    const pos = point.before(1);
    const target = ed.view.nodeDOM(pos);
    if (target instanceof HTMLElement) {
      const rect=target.getBoundingClientRect(), parent=mount.current.getBoundingClientRect();
      setGutter({pos,x:rect.left-parent.left-48,y:rect.top-parent.top+2});
    }
  },[ed,slash.position]);
  function hoverBlock(e:React.MouseEvent<HTMLElement>) {
    if (!ed || e.buttons || slash.view) return;
    const target=(e.target as Element).closest<HTMLElement>(".arc-prose > *");
    if (!target) return;
    const pos=ed.view.posAtDOM(target,0);
    const rect=target.getBoundingClientRect(), parent=e.currentTarget.getBoundingClientRect();
    setGutter({pos:Math.max(0,ed.state.doc.resolve(pos).depth ? ed.state.doc.resolve(pos).before(1):pos),
      x:rect.left-parent.left-48,y:rect.top-parent.top+2});
  }
  function addBlock() {
    if (!ed || !gutter) return;
    const after=gutter.pos+(ed.state.doc.nodeAt(gutter.pos)?.nodeSize || 0);
    ed.chain().focus().insertContentAt(after,{type:"paragraph",content:[{type:"text",text:"/"}]}).setTextSelection(after+2).run();
    slash.update(ed,true);
  }
  function moveBlock(direction:number) {
    if (!ed || !gutter) return;
    const pos = gutter.pos;
    const node = ed.state.doc.nodeAt(pos);
    if (!node) return;
    const other = direction < 0 ? ed.state.doc.resolve(pos).nodeBefore : ed.state.doc.nodeAt(pos+node.nodeSize);
    if (!other) return;
    const start = direction < 0 ? pos-other.nodeSize : pos;
    ed.view.dispatch(ed.state.tr.replaceWith(start,start+node.nodeSize+other.nodeSize,direction<0 ? [node,other] : [other,node]));
  }
  return <div className="arc arc-rich flex min-h-0 flex-1 flex-col"
    style={{"--arc-page":page+"px","--arc-zoom":zoom/100} as React.CSSProperties}
    onKeyDown={e=>{
      if (e.nativeEvent.isComposing) return;
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="f") {e.preventDefault();setFind(true);}
      if ((e.ctrlKey||e.metaKey) && e.altKey && e.key.toLowerCase()==="c") {e.preventDefault();annotate("批注");}
      if (e.key==="Escape" && (find||image||outline)) {
        e.preventDefault();e.stopPropagation();
        if (image) setImage(""); else if (find) setFind(false); else setOutline(false);
        ed?.commands.focus();
      }
    }}>
    {slash.view}
    {menu && <ArcMenu menu={menu} close={()=>setMenu(undefined)}/>}
    {floating && !menu && createPortal(<div className="arc-popup arc-floating" style={{left:floating.x,top:floating.y}}>
      {quick.slice(0,7).map(actionButton)}
    </div>,document.body)}
    {image && <PlainButton autoFocus aria-label="关闭大图" className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-8" onClick={() => setImage("")}><img className="max-h-[90vh] max-w-full" src={image} alt="放大查看"/></PlainButton>}
    <div className="arc-strip">
      <PlainButton className="arc-icon" title="目录与书签" aria-pressed={outline} onClick={() => setOutline(!outline)}><ListTree size={16}/></PlainButton>
      <div className="flex-1"/>
      <PlainButton className="arc-icon" aria-pressed={toolbar} title="格式工具栏" onClick={() => setToolbar(!toolbar)}><Wrench size={15}/></PlainButton>
      <PlainButton className="arc-icon" title="查找与替换" onClick={() => setFind(!find)}><Search size={15}/></PlainButton>
      <PlainButton className="arc-icon" title="页面设置" onClick={e => setMenu(popup(e,settings()))}><Settings2 size={16}/></PlainButton>
    </div>
    {notice && <PlainButton className="px-4 py-1 text-xs text-muted-foreground" onClick={() => setNotice("")}>{notice} ×</PlainButton>}
    {find && <div className="arc-find">
      <FieldInput autoFocus aria-label="查找内容" value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="查找" onKeyDown={e => { if (e.key === "Enter") findNext(e.shiftKey); }}/>
      <span>{matches.length} 项</span>
      <PlainButton className="arc-icon" title="上一个" onClick={() => findNext(true)}><ChevronUp size={14}/></PlainButton>
      <PlainButton className="arc-icon" title="下一个" onClick={() => findNext()}><ChevronDown size={14}/></PlainButton>
      <FieldInput aria-label="替换内容" value={replacement} onChange={e => setReplacement(e.target.value)} placeholder="替换为"/>
      <PlainButton disabled={!matches.length} onClick={()=>replaceMatches(false)}>替换</PlainButton>
      <PlainButton disabled={!matches.length} onClick={()=>replaceMatches(true)}>全部替换</PlainButton>
      <PlainButton className="arc-icon" title="关闭查找" onClick={()=>setFind(false)}><X size={14}/></PlainButton>
    </div>}
    {error && <PlainButton className="p-2 text-sm text-destructive" onClick={()=>{setError(false);retry(n=>n+1);}}>编辑区加载失败，点击重试</PlainButton>}
    {toolbar && <div className="arc-tools" role="group" aria-label="格式工具">
      {[blocks[0],...quick,...blocks.slice(1)].map(actionButton)}
      <PlainButton title="撤销" disabled={!state.undo} onClick={()=>history("undo")}><Undo2 size={16}/></PlainButton>
      <PlainButton title="重做" disabled={!state.redo} onClick={()=>history("redo")}><Redo2 size={16}/></PlainButton>
    </div>}
    <div className="relative flex min-h-0 flex-1">
      {outline && <nav className="arc-outline" aria-label="章节导航">
        <div className="arc-label">目录<PlainButton className="ml-auto" title="收起目录" onClick={()=>setOutline(false)}><X size={14}/></PlainButton></div>
        {!headings.length && <p className="px-3 py-1 text-xs text-muted-foreground">暂无标题</p>}
        {headings.map(h=><PlainButton className="arc-file" key={h.at} style={{paddingLeft:10+(h.depth-1)*12}} onClick={()=>locate(h.at)}><span className="truncate">{h.title}</span></PlainButton>)}
        {marks.length>0 && <div className="arc-label">书签</div>}
        {marks.map(m=><PlainButton className="arc-file" key={m.at} onClick={()=>locate(m.at)}><Bookmark size={13}/><span className="truncate">{m.title}</span></PlainButton>)}
      </nav>}
      <div className="relative min-w-0 flex-1" onMouseLeave={()=>{if(!slash.view) setGutter(undefined);}} onMouseMove={hoverBlock}>
        <article ref={mount} aria-busy={!ready} className="h-full" onContextMenu={bodyMenu}
          onScroll={()=>setGutter(undefined)}
          onMouseUp={e=>{
            if (e.button!==0) return;
            const {clientX,clientY}=e;
            requestAnimationFrame(()=>{
              if (ed && !ed.isDestroyed && selected()) setFloating({x:Math.max(8,Math.min(innerWidth-229,clientX-108)),y:Math.max(6,clientY-49)});
            });
          }}/>
        {gutter && <div className="arc-gutter" style={{left:gutter.x,top:gutter.y}} onMouseDown={e=>e.preventDefault()}>
          <PlainButton title="下方插入" onClick={addBlock}><Plus/></PlainButton>
          <PlainButton title="段落操作" onClick={e=>{
            if (!ed) return;
            const pos=gutter.pos, size=ed.state.doc.nodeAt(pos)?.nodeSize || 0;
            setMenu(popup(e,[
              {label:"上移段落",run:()=>moveBlock(-1),disabled:pos===0},
              {label:"下移段落",run:()=>moveBlock(1),disabled:pos+size===ed.state.doc.content.size},
              {label:"复制段落",run:()=>ed.chain().focus().insertContentAt(pos+size,ed.state.doc.nodeAt(pos)!.toJSON()).run()},
              {label:"删除段落",danger:true,run:()=>ed.chain().focus().deleteRange({from:pos,to:pos+size}).run()},
            ]));
          }}><GripVertical/></PlainButton>
        </div>}
      </div>
    </div>
  </div>;
}
