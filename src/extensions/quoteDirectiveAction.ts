import {
	Decoration,
	ViewPlugin,
	WidgetType,
	type EditorView,
	type ViewUpdate,
} from "@codemirror/view";
import { editorInfoField, MarkdownView } from "obsidian";
import { processQuoteAtOffset } from "../commands/processQuoteUnderCursor";
import { detectQuoteParagraphs } from "../quoteDetection";

class ProcessQuoteButton extends WidgetType {
	constructor(private readonly offset: number) {
		super();
	}

	eq(other: ProcessQuoteButton): boolean {
		return other.offset === this.offset;
	}

	toDOM(view: EditorView): HTMLElement {
		const button = view.dom.ownerDocument.createElement("button");
		button.type = "button";
		button.className = "quote-leap-process-quote";
		button.setAttribute("aria-label", "Process this quote");
		button.title = "Process this quote";
		button.textContent = "\u201C";
		button.addEventListener("click", (event) => {
			event.stopPropagation();
			const note = view.state.field(editorInfoField, false);
			if (note instanceof MarkdownView && !view.state.readOnly) {
				processQuoteAtOffset(note, this.offset, true);
			}
		});
		return button;
	}
}

const directiveLine = Decoration.line({ class: "quote-leap-directive-line" });

function buildDecorations(view: EditorView) {
	if (
		view.state.readOnly ||
		!(view.state.field(editorInfoField, false) instanceof MarkdownView)
	) {
		return Decoration.none;
	}
	return Decoration.set(
		detectQuoteParagraphs(view.state.doc.toString()).flatMap((quote) => {
			const lineStart = view.state.doc.lineAt(quote.startOffset).from;
			return [
				directiveLine.range(lineStart),
				Decoration.widget({
					widget: new ProcessQuoteButton(quote.startOffset),
					side: -1,
				}).range(lineStart),
			];
		}),
		true,
	);
}

export const quoteDirectiveAction = ViewPlugin.fromClass(
	class {
		decorations;

		constructor(view: EditorView) {
			this.decorations = buildDecorations(view);
		}

		update(update: ViewUpdate): void {
			if (
				update.docChanged ||
				update.startState.readOnly !== update.state.readOnly ||
				update.startState.field(editorInfoField, false) !==
					update.state.field(editorInfoField, false)
			) {
				this.decorations = buildDecorations(update.view);
			}
		}
	},
	{ decorations: (plugin) => plugin.decorations },
);
