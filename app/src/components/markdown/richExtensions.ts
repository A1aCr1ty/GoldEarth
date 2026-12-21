import { Node, type Editor, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Details, { DetailsSummary, DetailsContent } from "@tiptap/extension-details";
import Image from "@tiptap/extension-image";
import Highlight from "@tiptap/extension-highlight";
import { TextStyle, Color, BackgroundColor } from "@tiptap/extension-text-style";
import Mathematics from "@tiptap/extension-mathematics";
import "katex/dist/katex.min.css";

const Annotation = Node.create({
  name:"arcNote", inline:true, group:"inline", atom:true,
  addAttributes: () => ({ kind:{default:"批注"}, label:{default:""} }),
  renderHTML: ({node}) => ["small",{class:"arc-comment"},node.attrs.kind+" · "+node.attrs.label],
  renderMarkdown: node => "<!-- "+node.attrs?.kind+"："+node.attrs?.label+" -->",
  markdownTokenizer: {
    name:"arcNote",level:"inline",start:src => src.indexOf("<!-- "),
    tokenize(src) {
      const m = /^<!-- (批注|书签)：(.*?) -->/.exec(src);
      if (m) return {type:"arcNote", raw:m[0], kind:m[1], label:m[2]};
    },
  },
  parseMarkdown: t => ({type:"arcNote",attrs:{kind:t.kind,label:t.label}}),
});

const Fold = Details.extend({
  markdownTokenizer: {
    name:"details", level:"block", start:src => src.indexOf("<details"),
    tokenize(src,_tokens,lexer) {
      const m = /^<details(?: open)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/.exec(src);
      if (m) return {type:"details",raw:m[0],summary:lexer.inlineTokens(m[1]),body:lexer.blockTokens(m[2].trim())};
    },
  },
  parseMarkdown: (token,h) => ({type:"details",content:[
    {type:"detailsSummary",content:h.parseInline(token.summary)},
    {type:"detailsContent",content:token.body.length ? h.parseChildren(token.body) : [{type:"paragraph"}]},
  ]}),
  renderMarkdown: (node,h) => {
    const [summary,body] = node.content || [];
    return "<details>\n<summary>"+h.renderChildren(summary?.content || [])+"</summary>\n\n"+
      h.renderChildren(body?.content || [], "\n\n")+"\n\n</details>";
  }
});

const Column = Node.create({
  name:"arcColumn",content:"block+",isolating:true,
  parseHTML: () => [{tag:"div.arcmd-column"}],
  renderHTML: () => ["div",{class:"arcmd-column"},0],
  renderMarkdown: (node,h) => '<div class="arcmd-column" style="flex:1;min-width:0">\n\n'+h.renderChildren(node.content||[],"\n\n")+'\n\n</div>',
});
const Columns = Node.create({
  name:"arcColumns",group:"block",content:"arcColumn arcColumn",isolating:true,
  parseHTML: () => [{tag:"div.arcmd-columns"}],
  renderHTML: () => ["div",{class:"arcmd-columns"},0],
  renderMarkdown: (node,h) => '<div class="arcmd-columns" style="display:flex;gap:24px">\n\n'+h.renderChildren(node.content||[],"\n\n")+'\n\n</div>',
  markdownTokenizer: {
    name:"arcColumns", level:"block", start:src => src.indexOf('<div class="arcmd-columns"'),
    tokenize(src,_tokens,lexer) {
      const m = /^<div class="arcmd-columns"[^>]*>\s*<div class="arcmd-column"[^>]*>([\s\S]*?)<\/div>\s*<div class="arcmd-column"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/.exec(src);
      if (m) return { type:"arcColumns",raw:m[0],columns:m.slice(1).map(c=>lexer.blockTokens(c.trim())) };
    }
  },
  parseMarkdown: (token,h) => ({type:"arcColumns",content:token.columns.map((tokens: []) => ({
    type:"arcColumn",content:tokens.length ? h.parseChildren(tokens) : [{type:"paragraph"}],
  }))}),
});

const Styled = TextStyle.extend({
  renderMarkdown(node,h) {
    const style = ["color","backgroundColor"].flatMap(key => {
      const value = node.attrs?.[key];
      if (!value || !/^(#[\da-f]{3,8}|rgb\([\d, ]+\))$/i.test(value)) return [];
      return [(key === "color" ? "color" : "background-color")+": "+value];
    }).join("; ");
    return '<span style="'+style+'">'+h.renderChildren(node)+'</span>';
  }
});

export function richExtensions(getEditor: () => Editor | undefined) {
  return [
    StarterKit.configure({ undoRedo:false, link:{openOnClick:false,autolink:false}, trailingNode:false }),
    Markdown, TableKit, TaskList, TaskItem.configure({nested:true, a11y:{checkboxLabel:node=>"待办 "+node.textContent}}), Fold, DetailsContent, DetailsSummary,
    Column, Columns, Annotation, Styled, Color, BackgroundColor, Highlight, Image.configure({inline:true}),
    Mathematics.configure({
      katexOptions:{throwOnError:false,trust:false},
      blockOptions:{onClick:(node,pos) => {
        const latex = window.prompt("编辑公式",node.attrs.latex);
        if (latex?.trim()) getEditor()?.chain().focus().updateBlockMath({pos,latex}).run();
      }},
      inlineOptions:{onClick:(node,pos) => {
        const latex = window.prompt("编辑公式",node.attrs.latex);
        if (latex?.trim()) getEditor()?.chain().focus().updateInlineMath({pos,latex}).run();
      }},
    }),
  ];
}

export function twoColumns(): JSONContent {
  return {type:"arcColumns",content:[0,1].map(() => ({type:"arcColumn",content:[{type:"paragraph"}]}))};
}
