export interface SlashCommand {
  label: string;
  aliases: string[];
  hint: string;
  before: string;
  after: string;
  children?: SlashCommand[];
}

function command(label: string, aliases: string, hint: string, before: string, after = ""): SlashCommand {
  return { label, aliases: aliases.split(" "), hint, before, after };
}

const headings = [
  ...["一","二","三","四","五","六"].map((n,i) => {
    const pinyin = ["yi","er","san","si","wu","liu"][i];
    const hashes = "#".repeat(i+1);
    return command(n + "级标题", ["h"+(i+1),"标题","heading","title","biaoti","bt",
      pinyin+"jibiaoti",pinyin[0]+"jbt",hashes].join(" "), "H"+(i+1), hashes+" ");
  }),
];
const quick = [
  ...headings.slice(0,5),
  command("有序列表","ordered numbered list youxuliebiao yxlb liebiao lb","1.","1. "),
  command("无序列表","bullet unordered list wuxuliebiao wxlb liebiao lb","•","- "),
  command("待办事项","任务 todo task renwu rw daiban db dbsx","☑","- [ ] "),
  command("代码块","code snippet daima daimakuai dm dmk","</>","```\n","\n```"),
  command("引用","quote cite yinyong yy",">","> "),
  command("高亮块","callout highlight gaoliangkuai glk","! ","> [!NOTE]\n> "),
  command("分隔线","divider rule line fengexian fgx","—","---\n"),
];
const blocks = [
  command("表格","table biaoge bg","表","| 列一 | 列二 |\n| --- | --- |\n| "," |  |"),
  command("折叠块","折叠 toggle details fold collapse zhediekuai zdk zhedie","",
    "<details>\n<summary>折叠标题</summary>\n\n","\n\n</details>"),
  command("分栏","columns grid fenlan fl shuanglan","",
    '<div class="arcmd-columns" style="display:flex;gap:24px">\n\n<div class="arcmd-column" style="flex:1;min-width:0">\n\n',
    '\n\n</div>\n\n<div class="arcmd-column" style="flex:1;min-width:0">\n\n右栏\n\n</div>\n\n</div>'),
  command("公式","math formula equation latex tex gongshi gs","Σ","$$\n","\n$$"),
  command("链接到文档","wiki backlink 双链 shuanglian sl wendang wd","[[","[[","]]"),
];
function group(label: string, aliases: string, children: SlashCommand[]): SlashCommand {
  return { ...command(label,aliases,"",""), children };
}
const categories = [
  group("媒体与文档","media file document meiti wendang",[
    command("图片","image picture media tupian tp","![]","![","](https://)"),
    command("链接","link url lianjie lj","[]","[","](https://)"),
    command("PDF 文档","pdf document wendang","PDF","[PDF 文档](",")"),
    command("EPUB 电子书","epub ebook dianzishu dzs","EPUB","[电子书](",")"),
    command("HTML 文档","html web wangye wy","HTML","[网页](",")"),
  ]),
  group("图表与白板","diagram chart canvas tubiao baiban",[
    command("流程图","mermaid flowchart diagram liuchengtu lct","","```mermaid\nflowchart LR\n  A --> B","\n```"),
    command("时序图","mermaid sequence diagram shixutu sxt","","```mermaid\nsequenceDiagram\n  A->>B: ","\n```"),
    command("状态图","mermaid state diagram zhuangtaitu ztt","","```mermaid\nstateDiagram-v2\n  [*] --> ","\n```"),
    command("时间线图","mermaid timeline shijianxian sjx","","```mermaid\ntimeline\n  今天 : ","\n```"),
    command("手绘白板","excalidraw whiteboard baiban bb","","```excalidraw\n",
      '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}\n```'),
  ]),
  group("数据库","database shujuku sjk",[
    command("关联数据库视图","linked database glst","", '<!-- arcmd-db:view {"target":"',
      '.db.md","view":"view_table"} -->\n\n<!-- /arcmd-db:view -->'),
    command("任务表模板","task tracker database renwubiao","","| 任务 | 状态 | 截止日期 |\n| --- | --- | --- |\n| "," | 未开始 |  |"),
    command("项目表模板","project database xiangmubiao","","| 项目 | 负责人 | 进度 |\n| --- | --- | ---: |\n| "," |  | 0% |"),
  ]),
];
export const slashHome = [...quick,...blocks,...categories];
const commands = [...slashHome, headings[5], command("正文","text paragraph zhengwen zw wenben","¶",""),
  ...categories.flatMap(category => category.children ?? [])];

export function suggestions(query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return slashHome;
  function score(item: SlashCommand) {
    const keys = [item.label,...item.aliases];
    if (keys.includes(q)) return 0;
    if (keys.some(key => key.startsWith(q))) return 1;
    return keys.some(key => key.includes(q)) ? 2 : 3;
  }
  return commands.filter(item => score(item) < 3).sort((a,b) => score(a)-score(b));
}

// Only consume an isolated command line. Never replace prose after the caret.
export function slashRange(text: string, caret: number) {
  if (caret < text.length && text[caret] !== "\n") return;
  const start = text.lastIndexOf("\n",caret-1)+1;
  const match = /^([ \t]{0,3})[/／]([^\s/／]{0,40})$/u.exec(text.slice(start,caret));
  if (match) return { from: start + match[1].length, to: caret, query: match[2] };
}
