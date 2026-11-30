import {
	Decoration,
	ViewPlugin,
	WidgetType,
	type EditorView,
	type ViewUpdate,
} from "@codemirror/view";
import { editorInfoField, MarkdownView, setIcon } from "obsidian";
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
		setIcon(button, "quote");
		button.addEventListener("click", (event) => {
			event.stopPropagation();
			const note = view.state.field(editorInfoField, false);
			if (note instanceof MarkdownView && !view.state.readOnly) {
				processQuoteAtOffset(note, this.offset);
			}
		});
		return button;
	}
}

function buildDecorations(view: EditorView) {
	if (
		view.state.readOnly ||
		!(view.state.field(editorInfoField, false) instanceof MarkdownView)
	) {
		return Decoration.none;
	}
	return Decoration.set(
		detectQuoteParagraphs(view.state.doc.toString()).map((quote) =>
			Decoration.widget({
				widget: new ProcessQuoteButton(quote.startOffset),
				side: -1,
			}).range(quote.startOffset),
		),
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
