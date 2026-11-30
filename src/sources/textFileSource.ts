import type { SourceDocument } from "./types";
import { createSelector, encodeSelector } from "../utils/textQuoteSelector";
import { sourceUri } from "../utils/sourceUri";

/**
 * Create a SourceDocument from a plain text file (.txt or .md).
 *
 * @param path - The file path
 * @param content - The text content of the file
 * @param locationType - Whether the file is from the vault or external
 */
export function createTextFileSource(
	path: string,
	content: string,
	locationType: "vault" | "external",
): SourceDocument {
	return {
		textContent: content,

		createSourceLink(startPosition: number, endPosition: number): string {
			const prefix = content.slice(Math.max(0, startPosition - 30), startPosition);
			const suffix = content.slice(endPosition, Math.min(content.length, endPosition + 30));
			const exact = content.slice(startPosition, endPosition);
			const selector = createSelector(exact, prefix, suffix);
			const fragment = encodeSelector(selector);
			return `[↗](<${sourceUri(path, locationType)}${fragment}>)`;
		},
	};
}
