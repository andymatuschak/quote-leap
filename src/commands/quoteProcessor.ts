import { Editor } from "obsidian";
import type { MatchResult, QuoteParagraph, QuoteProcessResult } from "../types";
import type { SourceDocument } from "../sources/types";
import { findMatches, MatchCandidatesTruncatedError, type MatcherConfig } from "../fuzzyMatcher";
import { formatBlockQuoteWithSource } from "../utils/blockQuoteFormatter";
import { createEditorChanges } from "./quoteProcessorUtils";
import { AlignmentBudgetExceededError } from "../alignmentMatcher";
import { MAX_QUOTED_PASSAGE_CHARACTERS } from "../utils/sourceLimits";

/**
 * Process a single quote against a SourceDocument
 */
export function processQuoteWithSource(
	quote: QuoteParagraph,
	source: SourceDocument,
	config?: Partial<MatcherConfig>,
): QuoteProcessResult {
	// Merge the quote's expandTo preference into the config
	const mergedConfig: Partial<MatcherConfig> = {
		...config,
		expandTo: quote.expandTo,
	};
	let matches: MatchResult[];
	try {
		matches = findMatches(quote.rawText, source.textContent, mergedConfig, {
			segments: source.segments,
			semanticRanges: source.semanticRanges,
		});
	} catch (error) {
		if (error instanceof AlignmentBudgetExceededError) return { status: "too-large" };
		if (error instanceof MatchCandidatesTruncatedError) {
			return { status: "multiple-matches" };
		}
		throw error;
	}

	if (matches.length === 0) {
		return { status: "no-match" };
	}

	if (matches.length === 1) {
		const match = matches[0];
		if (!match) {
			return { status: "no-match" };
		}
		if (
			match.passageText.length > MAX_QUOTED_PASSAGE_CHARACTERS ||
			match.passageEnd - match.passageStart > MAX_QUOTED_PASSAGE_CHARACTERS
		) {
			return { status: "too-large" };
		}
		return {
			status: "success",
			replacement: formatBlockQuoteWithSource(match, source),
		};
	}

	return {
		status: "multiple-matches",
	};
}

/**
 * Apply multiple quote results in a single transaction using a SourceDocument
 */
export function applyQuoteResults(
	editor: Editor,
	quotes: readonly QuoteParagraph[],
	results: QuoteProcessResult[],
): void {
	const changes = createEditorChanges(quotes, results, (offset) => editor.offsetToPos(offset));

	// Apply all changes in a single transaction (single undo operation)
	if (changes.length > 0) {
		editor.transaction({
			changes,
		});
	}
}
