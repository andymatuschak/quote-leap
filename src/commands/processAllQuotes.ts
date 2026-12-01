import { Notice, MarkdownView } from "obsidian";
import { EditorView } from "@codemirror/view";
import type QuoteLeapPlugin from "../main";
import type { QuoteParagraph, QuoteProcessResult } from "../types";
import type { SourceDocument } from "../sources/types";
import { detectQuoteParagraphs } from "../quoteDetection";
import { SourceSelector } from "../ui/sourceSelector";
import { processQuoteWithSource, applyQuoteResults } from "./quoteProcessor";
import {
	setFailedQuotes,
	clearFailedQuotes,
	failedRangesField,
} from "../extensions/failedQuoteHighlighter";
import { clearAlignmentSourceCache } from "../alignmentMatcher";
import { MAX_PROCESS_ALL_DIRECTIVES } from "../utils/sourceLimits";

const PROCESSING_YIELD_INTERVAL_MS = 16;

/**
 * Check if command should be enabled (any quotes in document)
 */
export function canProcessAllQuotes(plugin: QuoteLeapPlugin): boolean {
	const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	if (!view) return false;

	const content = view.editor.getValue();
	return detectQuoteParagraphs(content, 1).length > 0;
}

/**
 * Get the CodeMirror EditorView from a MarkdownView
 */
function getEditorView(markdownView: MarkdownView): EditorView | null {
	// @ts-expect-error - Obsidian's editor.cm is not typed but gives access to CodeMirror
	return (markdownView.editor.cm as EditorView | undefined) ?? null;
}

export async function processAllQuotes(plugin: QuoteLeapPlugin): Promise<void> {
	const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	if (!view) {
		new Notice("No active Markdown view");
		return;
	}

	const editor = view.editor;
	const editorView = getEditorView(view);
	const content = editor.getValue();
	const file = view.file;
	const notePath = file?.path;

	const quotes = detectQuoteParagraphs(content, MAX_PROCESS_ALL_DIRECTIVES + 1);

	if (quotes.length === 0) {
		new Notice("No quote paragraphs found");
		return;
	}
	if (quotes.length > MAX_PROCESS_ALL_DIRECTIVES) {
		new Notice(`Process at most ${MAX_PROCESS_ALL_DIRECTIVES} quotes at a time`);
		return;
	}

	if (editorView) {
		editorView.dispatch({ effects: clearFailedQuotes.of(undefined) });
	}

	const noteChanged = (): boolean =>
		view.leaf.view !== view ||
		view.file !== file ||
		view.file?.path !== notePath ||
		view.editor !== editor ||
		editor.getValue() !== content;
	new SourceSelector(view.app, (source) => {
		processQuoteBatch(view, quotes, source, noteChanged);
	}).open();
}

export function processQuoteBatch(
	view: MarkdownView,
	quotes: readonly QuoteParagraph[],
	source: SourceDocument,
	noteChanged: () => boolean,
): void {
	void applyQuoteBatch(view, quotes, source, noteChanged).catch((error: unknown) => {
		console.error("Quote Leap could not process all quotes.", error);
		new Notice("Couldn’t process all quotes");
	});
}

async function applyQuoteBatch(
	view: MarkdownView,
	quotes: readonly QuoteParagraph[],
	source: SourceDocument,
	noteChanged: () => boolean,
): Promise<void> {
	if (quotes.length > MAX_PROCESS_ALL_DIRECTIVES) {
		new Notice(`Process at most ${MAX_PROCESS_ALL_DIRECTIVES} quotes at a time`);
		return;
	}
	const editor = view.editor;
	const editorView = getEditorView(view);
	const timerWindow = view.containerEl.ownerDocument.defaultView ?? window;
	const yieldToUi = (): Promise<void> =>
		new Promise((resolve) => timerWindow.setTimeout(resolve, 0));

	if (noteChanged()) {
		new Notice("The note changed while choosing a source. Run the command again.");
		return;
	}

	const results: QuoteProcessResult[] = [];
	const failedQuoteRanges: Array<{ from: number; to: number }> = [];
	let noMatchCount = 0;
	let multipleMatchCount = 0;
	let tooLargeCount = 0;
	let lastYield = timerWindow.performance.now();

	try {
		for (const quote of quotes) {
			const result = processQuoteWithSource(quote, source);
			results.push(result);

			switch (result.status) {
				case "success":
					break;
				case "no-match":
					noMatchCount++;
					failedQuoteRanges.push({ from: quote.startOffset, to: quote.endOffset });
					break;
				case "multiple-matches":
					multipleMatchCount++;
					failedQuoteRanges.push({ from: quote.startOffset, to: quote.endOffset });
					break;
				case "too-large":
					tooLargeCount++;
					failedQuoteRanges.push({ from: quote.startOffset, to: quote.endOffset });
					break;
			}

			if (timerWindow.performance.now() - lastYield >= PROCESSING_YIELD_INTERVAL_MS) {
				await yieldToUi();
				lastYield = timerWindow.performance.now();
				if (noteChanged()) {
					new Notice(
						"The note changed while quotes were processing. No changes were made.",
					);
					return;
				}
			}
		}
	} finally {
		clearAlignmentSourceCache();
	}

	if (noteChanged()) {
		new Notice("The note changed while quotes were processing. No changes were made.");
		return;
	}

	if (editorView && failedQuoteRanges.length > 0) {
		editorView.dispatch({ effects: setFailedQuotes.of(failedQuoteRanges) });
	}

	applyQuoteResults(editor, quotes, results);

	if (editorView && failedQuoteRanges.length > 0) {
		const mappedRanges = editorView.state.field(failedRangesField);
		if (mappedRanges.length > 0) {
			const firstFailed = mappedRanges[0]!;
			editorView.dispatch({
				effects: EditorView.scrollIntoView(firstFailed.from, { y: "center" }),
			});
		}
	}

	const parts: string[] = [];
	if (noMatchCount > 0) parts.push(`${noMatchCount} failed to match`);
	if (multipleMatchCount > 0) parts.push(`${multipleMatchCount} matched multiple locations`);
	if (tooLargeCount > 0) parts.push(`${tooLargeCount} exceeded the fuzzy-match limit`);
	new Notice(parts.length > 0 ? parts.join("\n") : "All quotes matched");
}
