const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const path = require("node:path");
const { createRequire } = require("node:module");

const file = path.resolve(__dirname, "../src/components/markdown/arc.ts");
const adapter = {};
const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
new Function("exports", "require", code)(adapter, createRequire(file));

let open;
before(async () => {
  const original = global.fetch;
  global.fetch = async url => new Response(fs.readFileSync(path.join(__dirname, "../public", url)));
  try { open = await adapter.loadArcMD(); } finally { global.fetch = original; }
});

test("the bundled ArcMD engine preserves Markdown and restores UTF-16 selections", () => {
  const original = "# 一\n\n😀中文\n\n- [ ] 项目\n";
  const doc = open(original);
  const a = original.indexOf("😀");
  const next = original.replace("😀", "😁");
  const { from, to, insert } = adapter.changeRange(original, next);
  assert.deepEqual([from, to, insert], [a, a + 2, "😁"]);
  assert.equal(doc("replace", a, a+2, from, to, insert, a+2, a+2).text, next);
  const undo = doc("undo");
  assert.deepEqual([undo.text, undo.start, undo.end, undo.redo], [original, a, a+2, true]);
  assert.equal(doc("redo").text, next);
  doc("close");
});

test("multiline paste, formatting and independent document histories", () => {
  const doc = open("");
  const other = open("另外一篇");
  const source = "---\ntitle: Demo\n---\n\n# Heading\n\n~~~js\n# code\n~~~\n";
  assert.equal(doc("replace", 0, 0, 0, 0, source, source.length, source.length).text, source);
  const a = source.indexOf("Heading");
  assert.equal(doc("replace", a, a+7, a, a+7, "**Heading**", a+2, a+9).text, source.replace("Heading", "**Heading**"));
  assert.equal(doc("undo").text, source);
  assert.equal(doc("undo").text, "");
  doc("close");
  assert.equal(other("state").undo, false);
  assert.equal(other("state").text, "另外一篇");
  other("close");
});

function loadHelper(name) {
  const filename = path.join(path.dirname(file), name + ".ts");
  const result = {};
  const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function("exports", "require", js)(result, createRequire(filename));
  return result;
}

test("GFM table actions preserve escaped separators, markup and header alignment", async () => {
  const { tableActions } = loadHelper("tableActions");
  const { unified } = await import("unified");
  const { default: parse } = await import("remark-parse");
  const { default: gfm } = await import("remark-gfm");
  const parser = unified().use(parse).use(gfm);
  let source = "前文\n\n| A | B |\n| --- | ---: |\n| **a\\|b** | 10 |\n| [c](url) | 2 |\n\n尾部";
  function act(label) {
    const table = parser.parse(source).children[1];
    tableActions(table,source,1,1,(a,b,insert) => {
      source = source.slice(0,a) + insert + source.slice(b);
    }).find(item => item?.label === label).run();
  }
  act("按此列升序排序");
  assert.equal(source, "前文\n\n| A | B |\n| --- | ---: |\n| [c](url) | 2 |\n| **a\\|b** | 10 |\n\n尾部");
  act("在左侧插入列");
  assert.ok(source.includes("| **a\\|b** |  | 10 |"));
  act("居中对齐");
  assert.ok(source.includes("| --- | :---: | ---: |"));
  act("删除列");
  assert.ok(source.includes("| A | B |"));
});

test("only supported Markdown marks become elements", () => {
  const { arcMarks } = loadHelper("marks");
  const root = { type: "root", children: [
    { type: "raw", value: '<span style="color: #4080d7">' },
    { type: "text", value: "海" }, { type: "raw", value: "</span>" },
    { type: "raw", value: '<span onclick="bad()">' },
    { type: "raw", value: "<!-- 批注：确认 -->" },
  ] };
  arcMarks()(root);
  assert.equal(root.children[0].properties.style, "color: #4080d7");
  assert.equal(root.children[0].children[0].value, "海");
  assert.equal(root.children[1].type, "raw");
  assert.equal(root.children[2].children[0].value, "批注：确认");
});

test("slash suggestions rank names, pinyin, abbreviations and English aliases", () => {
  const { suggestions } = loadHelper("slash");
  for (const [query, label] of [["bg","表格"],["表格","表格"],["biaoge","表格"],["H2","二级标题"],["ejbt","二级标题"],["dmk","代码块"],["任务","待办事项"],["ordered","有序列表"]]) {
    assert.equal(suggestions(query)[0].label,label);
  }
  assert.equal(suggestions("标题").length,6);
  assert.equal(suggestions("nomatch").length,0);
});

test("slash replacement is limited to an isolated command and preserves indentation", () => {
  const { slashRange } = loadHelper("slash");
  const source = "前文\n  ／表格\n后文";
  const range = slashRange(source,source.indexOf("格")+1);
  assert.equal(range.query,"表格");
  assert.equal(source.slice(0,range.from)+source.slice(range.to),"前文\n  \n后文");
  for (const line of ["a/b","https://example.com","/usr/local","    /code","//"]) {
    assert.equal(slashRange(line,line.length),undefined);
  }
  assert.equal(slashRange("/h2后文",3),undefined);
});
