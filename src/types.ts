export type ExpansionMode = "sentence" | "paragraph";

export interface QuoteParagraph {
	rawText: string; // Text after "quote " prefix, trimmed
	startOffset: number; // Character offset where "quote" starts
	endOffset: number; // Character offset where paragraph ends (before blank line)
	expandTo: ExpansionMode; // How to expand the match ("sentence" or "paragraph")
}

export interface MatchResult {
	/** Expanded source passage, with display-only markers omitted. */
	passageText: string;
	/** Raw source offsets used to build the citation selector. */
	passageStart: number;
	passageEnd: number;
}

/**
 * Result of processing a quote
 */
export type QuoteProcessResult =
	| { status: "success"; replacement: string }
	| { status: "no-match" }
	| { status: "too-large" }
	| { status: "multiple-matches" };
