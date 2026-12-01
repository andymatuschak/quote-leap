import type { EditorChange, EditorPosition } from "obsidian";
import type { QuoteParagraph, QuoteProcessResult } from "../types";

/** Only an unambiguous match is safe to insert automatically. */
export function getReplacementText(result: QuoteProcessResult): string | null {
	return result.status === "success" ? result.replacement : null;
}

/** Convert successful quote-processing results into one editor transaction. */
export function createEditorChanges(
	quotes: readonly QuoteParagraph[],
	results: QuoteProcessResult[],
	offsetToPos: (offset: number) => EditorPosition,
): EditorChange[] {
	const changes: EditorChange[] = [];
	for (let i = 0; i < quotes.length; i++) {
		const quote = quotes[i];
		const result = results[i];
		if (!quote || !result) continue;

		const replacement = getReplacementText(result);
		if (replacement === null) continue;

		const startPos = offsetToPos(quote.startOffset);
		const endPos = offsetToPos(quote.endOffset);

		changes.push({
			from: startPos,
			to: endPos,
			text: replacement,
		});
	}
	return changes;
}
