import type { MatchResult } from "../types";
import type { SourceDocument } from "../sources/types";

/** Preserve source text literally instead of letting it become active Markdown. */
function escapeMarkdownText(line: string): string {
	return line
		.replace(/&/g, "&amp;")
		.replace(/\\/g, "\\\\")
		.replace(/([`*_[\]<>~#$|=^%])/g, "\\$1")
		.replace(/^(\s*)([-+>])(?=\s)/, "$1\\$2")
		.replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2");
}

/**
 * Format a complete block quote replacement using a SourceDocument
 */
export function formatBlockQuoteWithSource(match: MatchResult, source: SourceDocument): string {
	// Split into lines, preserving empty lines (paragraph breaks)
	const inputLines = match.passageText.split("\n");
	const quotedLines: string[] = [];

	for (let i = 0; i < inputLines.length; i++) {
		const line = inputLines[i];
		if (line === undefined) continue;
		const trimmed = line.trim();

		// Preserve empty lines as "> " (quoted blank line) to maintain paragraph breaks
		// Only skip empty lines at the very end (trailing empty lines)
		if (trimmed === "") {
			// Check if there are any non-empty lines after this one
			const hasContentAfter = inputLines.slice(i + 1).some((l) => l.trim() !== "");
			if (hasContentAfter) {
				// This is a paragraph break, preserve it
				quotedLines.push("> ");
			}
			// Otherwise it's a trailing empty line, skip it
		} else {
			quotedLines.push(`> ${escapeMarkdownText(trimmed)}`);
		}
	}

	const sourceLink = source.createSourceLink(match.passageStart, match.passageEnd);
	quotedLines[quotedLines.length - 1] += ` ${sourceLink}`;

	return quotedLines.join("\n");
}
