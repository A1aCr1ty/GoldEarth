import type { Root, Element, RootContent } from "hast";

// Interpret only the small set of marks produced by the editor. Never enable
// arbitrary raw HTML, event handlers or CSS from the Markdown file.
export function arcMarks() {
  return (root: Root) => {
    function visit(parent: Root | Element) {
      const out: RootContent[] = [];
      const stack: Element[] = [];
      for (const child of parent.children) {
        if (child.type === "element") {
          if (child.position && (parent.type === "root" || child.tagName === "img" || child.tagName === "li")) {
            child.properties["data-start"] = child.position.start.offset;
            child.properties["data-end"] = child.position.end.offset;
          }
          visit(child);
        }
        if (child.type === "raw") {
          const open = /^<(u|mark|span)(?: style="(color|background-color): (#[\da-f]{6})")?>$/i.exec(child.value);
          if (open) {
            const mark: Element = { type: "element", tagName: open[1].toLowerCase(), children: [],
              properties: open[2] ? { style: open[2] + ": " + open[3] } : {} };
            (stack.at(-1)?.children ?? out).push(mark);
            stack.push(mark);
            continue;
          }
          if (stack.length && child.value === "</" + stack.at(-1)!.tagName + ">") {
            stack.pop();
            continue;
          }
          if (/^<!-- (批注|书签)：/.test(child.value)) {
            const label = child.value.slice(5, -4);
            const mark: Element = { type: "element", tagName: "small", properties: { className: ["arc-comment"] },
              children: [{ type: "text", value: label }] };
            (stack.at(-1)?.children ?? out).push(mark);
            continue;
          }
        }
        if (child.type !== "doctype") (stack.at(-1)?.children ?? out).push(child);
      }
      parent.children = out as Element["children"];
    }
    visit(root);
  };
}

