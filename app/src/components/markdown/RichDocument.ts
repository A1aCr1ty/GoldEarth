import { Editor, type JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { changeRange, type ArcDocument } from "./arc";

const parser = unified().use(remarkParse).use(remarkGfm);

// Markdown serializers normalize whitespace and delimiters. Reuse the original
// spans of unchanged top-level blocks instead of rewriting the whole note.
export class RichDocument {
  private engine: ArcDocument;
  private encoded: string;
  private original: { node: PMNode; source: string; gap: string }[] = [];
  private newline: string;
  private opening = "";
  private trailing = "";
  private last: {from:number;to:number};
  source: string;

  constructor(private editor: Editor, source: string) {
    this.source = source;
    this.newline = source.includes("\r\n") ? "\r\n" : "\n";
    const text = source.replace(/\r\n?/g,"\n");
    const blocks = parser.parse(text).children;
    const doc = editor.state.doc;
    if (blocks.length && blocks.length === doc.childCount) {
      this.opening = text.slice(0,blocks[0].position!.start.offset);
      this.trailing = text.slice(blocks[blocks.length-1].position!.end.offset);
      this.original = blocks.map((block,i) => ({
        node:doc.child(i),
        source:text.slice(block.position!.start.offset,block.position!.end.offset),
        gap:i ? text.slice(blocks[i-1].position!.end.offset,block.position!.start.offset) : "",
      }));
    }
    this.encoded = JSON.stringify(doc.toJSON());
    this.engine = globalThis.openArcDocument(this.encoded);
    this.last = editor.state.selection;
  }

  private serialize() {
    const {doc} = this.editor.state;
    const md = this.editor.markdown!;
    const pieces: string[] = [];
    doc.forEach((node,_,i) => {
      const original = this.original[i];
      const gap = i ? original?.gap || "\n\n" : "";
      if (original?.node.eq(node)) pieces.push(gap + original.source);
      else {
        const content = md.serialize({type:"doc",content:[node.toJSON()]});
        pieces.push(gap + (content || (doc.childCount > 1 ? "&nbsp;" : "")));
      }
    });
    return (this.opening + pieces.join("") + this.trailing).replace(/\n/g,this.newline);
  }

  // ArcMD records the rich tree so a single undo also restores empty headings,
  // table cells and marks that have no lossless Markdown cursor equivalent.
  commit() {
    const current = JSON.stringify(this.editor.getJSON());
    const {from,to} = this.editor.state.selection;
    if (current === this.encoded) return;
    const diff = changeRange(this.encoded,current);
    const next = this.serialize();
    const snapshot = this.engine("replace",this.last.from,this.last.to,diff.from,diff.to,diff.insert,from,to);
    this.last = {from,to};
    this.encoded = snapshot.text;
    this.source = next;
    return snapshot;
  }
  selection() { this.last = this.editor.state.selection; }
  history(direction: "undo"|"redo") {
    const snapshot = this.engine(direction);
    const doc: JSONContent = JSON.parse(snapshot.text);
    this.encoded = snapshot.text;
    this.editor.commands.setContent(doc,{emitUpdate:false});
    this.editor.chain().setTextSelection({from:snapshot.start,to:snapshot.end}).focus().scrollIntoView().run();
    this.source = this.serialize();
    this.selection();
    return snapshot;
  }
  close() { this.engine("close"); }
}
