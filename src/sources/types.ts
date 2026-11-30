/** Structural confidence attached to searchable source text. */
export type SourceContentKind = "main" | "ancillary" | "navigation" | "unknown";

/**
 * A non-overlapping searchable section. Matchers should not align across section
 * boundaries (for example, from the end of one EPUB chapter into the next).
 */
export interface SourceTextSegment {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly contentKind: SourceContentKind;
}

/**
 * Exact structural metadata for a range within a source segment. These ranges
 * can represent nested material such as an EPUB note reference inside a chapter.
 */
export interface SourceSemanticRange extends SourceTextSegment {
	/** Omit this range's tokens from alignment while retaining original offsets. */
	readonly ignoreForMatching?: boolean;
}

/**
 * Abstraction for source documents that can be matched against quotes.
 * Supports both vault files and external files.
 */
export interface SourceDocument {
	/** The full extracted text content for matching */
	readonly textContent: string;

	/** Optional structural boundaries for formats such as EPUB. */
	readonly segments?: readonly SourceTextSegment[];

	/** Optional fine-grained structural semantics within the source. */
	readonly semanticRanges?: readonly SourceSemanticRange[];

	/**
	 * Create a markdown link pointing to a specific location in the source.
	 * @param startPosition - Character offset where the match starts
	 * @param endPosition - Character offset where the match ends
	 * @returns A markdown link string (e.g., "[↗](path#selector(...))")
	 */
	createSourceLink(startPosition: number, endPosition: number): string;
}
