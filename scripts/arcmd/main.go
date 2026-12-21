package main

import (
	"github.com/Ciao1019/ArcMD/internal/document"
	"syscall/js"
)

// Keep Markdown literal. Structural autoformatting would remove source markers.
func open(_ js.Value, args []js.Value) any {
	doc := document.New()
	doc.Blocks[0] = document.NewBlock("raw", args[0].String())
	engine := document.NewEngineOwned(doc)
	var call js.Func
	call = js.FuncOf(func(_ js.Value, a []js.Value) any {
		switch a[0].String() {
		case "close":
			call.Release()
			return nil
		case "replace":
			engine.SetSelection(a[1].Int(), a[2].Int())
			engine.ReplaceLiteral(a[3].Int(), a[4].Int(), a[5].String())
			engine.SetSelection(a[6].Int(), a[7].Int())
		case "undo":
			engine.Undo()
		case "redo":
			engine.Redo()
		}
		return map[string]any{"text": engine.Doc.Blocks[0].Text(), "start": engine.Anchor, "end": engine.Caret, "undo": engine.CanUndo(), "redo": engine.CanRedo()}
	})
	return call
}
func main() {
	js.Global().Set("openArcDocument", js.FuncOf(open))
	select {}
}
