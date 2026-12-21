import "./wasm_exec.js";

export type Snapshot = { text: string; start: number; end: number; undo: boolean; redo: boolean };
export interface ArcDocument {
  (op: "close"): void;
  (op: "state" | "undo" | "redo"): Snapshot;
  (op: "replace", anchor: number, caret: number, from: number, to: number, insert: string, start: number, end: number): Snapshot;
}
declare global {
  var Go: new () => { importObject: WebAssembly.Imports; run(instance: WebAssembly.Instance): Promise<void> };
  var openArcDocument: (text: string) => ArcDocument;
}

let runtime: Promise<void> | undefined;
async function boot() {
  const go = new Go();
  const response = await fetch("/arcmd/engine.wasm");
  if (!response.ok) throw new Error("ArcMD " + response.status);
  // Tauri and Vite can return different MIME types for bundled resources.
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
  void go.run(instance);
  if (!globalThis.openArcDocument) throw new Error("ArcMD 初始化失败");
}
export async function loadArcMD() {
  runtime ??= boot().catch(error => { runtime = undefined; throw error; });
  await runtime;
  return globalThis.openArcDocument;
}

// DOM selection offsets and ArcMD are both UTF-16. Keep surrogate pairs intact
// when two emoji share a leading surrogate.
export function changeRange(old: string, next: string) {
  let from = 0, to = old.length, end = next.length;
  while (from < to && from < end && old[from] === next[from]) from++;
  if (from && /[\uD800-\uDBFF]/.test(old[from - 1])) from--;
  while (to > from && end > from && old[to - 1] === next[end - 1]) { to--; end--; }
  if (/[\uDC00-\uDFFF]/.test(old.charAt(to))) { to++; end++; }
  return { from, to, insert: next.slice(from, end) };
}
