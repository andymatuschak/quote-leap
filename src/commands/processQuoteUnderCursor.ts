import { Notice, MarkdownView } from "obsidian";
import type { EditorView } from "@codemirror/view";
import type QuoteLeapPlugin from "../main";
import type { QuoteParagraph, QuoteProcessResult } from "../types";
import type { SourceDocument } from "../sources/types";
import { detectQuoteParagraphs } from "../quoteDetection";
import { processQuoteBatch } from "./processAllQuotes";
import { SourceSelector } from "../ui/sourceSelector";
import { processQuoteWithSource, applyQuoteResults } from "./quoteProcessor";
import { setFailedQuotes, clearFailedQuotes } from "../extensions/failedQuoteHighlighter";
import { clearAlignmentSourceCache } from "../alignmentMatcher";

/**
 * Find the directive that contains this editor offset.
 */
function findQuoteAtOffset(content: string, offset: number): QuoteParagraph | undefined {
	const quotes = detectQuoteParagraphs(content);
	return quotes.find((quote) => offset >= quote.startOffset && offset <= quote.endOffset);
}

/**
 * Get the CodeMirror EditorView from a MarkdownView
 */
function getEditorView(markdownView: MarkdownView): EditorView | null {
	// @ts-expect-error - Obsidian's editor.cm is not typed but gives access to CodeMirror
	return (markdownView.editor.cm as EditorView | undefined) ?? null;
}

/**
 * Execute the command
 */
export async function processQuoteUnderCursor(plugin: QuoteLeapPlugin): Promise<void> {
	const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	if (!view) {
		new Notice("No active Markdown view");
		return;
	}

	processQuoteAtOffset(view, view.editor.posToOffset(view.editor.getCursor()));
}

/** Process a directive in its own editor without moving the cursor. */
export function processQuoteAtOffset(
	view: MarkdownView,
	offset: number,
	offerProcessAll = false,
): void {
	const editor = view.editor;
	const editorView = getEditorView(view);
	const content = editor.getValue();
	const file = view.file;
	const notePath = file?.path;

	const quotes = detectQuoteParagraphs(content);
	const quote = quotes.find((quote) => offset >= quote.startOffset && offset <= quote.endOffset);
	if (!quote) {
		new Notice("Cursor is not in a quote paragraph");
		return;
	}

	editorView?.dispatch({ effects: clearFailedQuotes.of(undefined) });

	const noteChanged = (): boolean =>
		view.leaf.view !== view ||
		view.file !== file ||
		view.file?.path !== notePath ||
		view.editor !== editor ||
		editor.getValue() !== content;

	new SourceSelector(
		view.app,
		(source: SourceDocument, processAll) => {
			if (noteChanged()) {
				new Notice("The note changed while choosing a source. Run the command again.");
				return;
			}
			if (processAll) {
				processQuoteBatch(view, quotes, source, noteChanged);
				return;
			}
			let result: QuoteProcessResult;
			try {
				result = processQuoteWithSource(quote, source);
			} finally {
				clearAlignmentSourceCache();
			}
			applyQuoteResults(editor, [quote], [result]);

			// Show notice based on result status
			switch (result.status) {
				case "success":
					new Notice("Quote processed successfully");
					break;
				case "no-match":
					new Notice("No matching text found in source document");
					// Highlight the failed quote
					if (editorView) {
						editorView.dispatch({
							effects: setFailedQuotes.of([
								{ from: quote.startOffset, to: quote.endOffset },
							]),
						});
					}
					break;
				case "too-large":
					new Notice("Quotation is too large for fuzzy matching");
					if (editorView) {
						editorView.dispatch({
							effects: setFailedQuotes.of([
								{ from: quote.startOffset, to: quote.endOffset },
							]),
						});
					}
					break;
				case "multiple-matches":
					new Notice("Found multiple possible matches");
					// Highlight as failed (ambiguous match)
					if (editorView) {
						editorView.dispatch({
							effects: setFailedQuotes.of([
								{ from: quote.startOffset, to: quote.endOffset },
							]),
						});
					}
					break;
			}
		},
		offerProcessAll && quotes.length > 1,
	).open();
}

/**
 * Check if command should be enabled (cursor in quote)
 */
export function canProcessQuoteUnderCursor(plugin: QuoteLeapPlugin): boolean {
	const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	if (!view) return false;

	const editor = view.editor;
	return !!findQuoteAtOffset(editor.getValue(), editor.posToOffset(editor.getCursor()));
}
