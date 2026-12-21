import type { Table } from "mdast";
import type { Actions } from "./ArcMenu";

// Read each cell from its source span, including escaped pipes, links and
// emphasis. GFM's delimiter row lives in table.align, outside table.children.
export function tableActions(table: Table, text: string, row: number, column: number,
  apply: (start: number, end: number, source: string) => void): Actions {
  const cols = Math.max(...table.children.map(r => r.children.length));
  const align = Array.from({length: cols}, (_,i) => table.align?.[i] || null);
  const rows = table.children.map(r => Array.from({length: cols}, (_,i) => {
    const parts = r.children[i]?.children;
    if (!parts?.length) return "";
    return text.slice(parts[0].position!.start.offset,parts[parts.length-1].position!.end.offset);
  }));
  function save() {
    const lines = [rows[0],align.map(a => a === "left" ? ":---" : a === "right" ? "---:" : a === "center" ? ":---:" : "---"),...rows.slice(1)];
    apply(table.position!.start.offset!,table.position!.end.offset!,lines.map(line => "| " + line.join(" | ") + " |").join("\n"));
  }
  function insertColumn(index: number) {
    align.splice(index,0,null);
    rows.forEach(r => r.splice(index,0,""));
    save();
  }
  function insertRow(index: number) { rows.splice(index,0,Array(cols).fill("")); save(); }
  function sort(direction: number) {
    const header = rows.shift()!;
    rows.sort((a,b) => direction * a[column].localeCompare(b[column],"zh-CN",{numeric:true}));
    rows.unshift(header); save();
  }
  return [
    { label:"在上方插入行", run: () => insertRow(row) },
    { label:"在下方插入行", run: () => insertRow(row+1) },
    { label:"在左侧插入列", run: () => insertColumn(column) },
    { label:"在右侧插入列", run: () => insertColumn(column+1) },
    null,
    { label:"按此列升序排序", run: () => sort(1) },
    { label:"按此列降序排序", run: () => sort(-1) },
    ...(["left","center","right"] as const).map((a,i) => ({
      label:["左对齐","居中对齐","右对齐"][i], hint:align[column] === a ? "✓" : "", run: () => { align[column] = a; save(); }
    })),
    null,
    { label:"删除行", danger:true, disabled:rows.length < 2, run: () => { rows.splice(row,1); save(); } },
    { label:"删除列", danger:true, disabled:cols < 2, run: () => {
      rows.forEach(r => r.splice(column,1)); align.splice(column,1); save();
    }},
  ];
}
