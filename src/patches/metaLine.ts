import { Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";

/**
 * Hides the hkn-meta marker line in Live Preview through a CodeMirror line
 * decoration. Styling it only in `.is-live-preview` leaves raw source mode
 * untouched, where the marker remains visible and editable.
 */
const META_LINE_RE = /^[ \t]*<!--\s*hkn-meta\b/;
const hiddenLine = Decoration.line({ class: "hkn-meta-line-hidden" });
// The marker is injected directly after frontmatter; scanning a generous
// prefix keeps per-keystroke work tiny even in very large notes.
const SCAN_LINE_LIMIT = 500;

function buildMetaLineDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  const count = Math.min(doc.lines, SCAN_LINE_LIMIT);
  for (let lineNumber = 1; lineNumber <= count; lineNumber++) {
    const line = doc.line(lineNumber);
    if (META_LINE_RE.test(line.text)) {
      builder.add(line.from, line.from, hiddenLine);
    }
  }
  return builder.finish();
}

export const metaLineHideExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildMetaLineDecorations(view);
    }

    update(update: ViewUpdate): void {
      if (update.docChanged) {
        this.decorations = buildMetaLineDecorations(update.view);
      }
    }
  },
  {
    decorations: (value) => value.decorations,
  },
);
