import search from "approx-string-match";

/**
 * A text quote selector as defined by the W3C Web Annotation Data Model
 */
export interface TextQuoteSelector {
	exact: string;
	prefix?: string;
	suffix?: string;
}

/**
 * A match found by the fuzzy anchoring algorithm
 */
export interface AnchorMatch {
	/** Start offset in the text */
	start: number;
	/** End offset in the text */
	end: number;
	/** Number of errors (edits) needed to match */
	errors: number;
	/** Match score (0-1, higher is better) */
	score: number;
}

/**
 * Options for fuzzy anchoring
 */
export interface AnchorOptions {
	/**
	 * Maximum error rate for matching the exact text (0-1).
	 * An error rate of 0.1 means up to 10% of characters can differ.
	 * Default: 0.1
	 */
	maxErrorRate?: number;

	/**
	 * Maximum error rate for matching prefix/suffix context (0-1).
	 * Context matching is typically more lenient than exact matching.
	 * Default: 0.2
	 */
	maxContextErrorRate?: number;

	/**
	 * A hint for where to start searching (character offset).
	 * When provided, matches closer to this position are preferred.
	 */
	hint?: number;

	/**
	 * Maximum number of equally good occurrences to consider. This bounds the
	 * work needed to disambiguate pathological repetitive documents.
	 * Default: 10,000
	 */
	maxCandidates?: number;

	/** Estimated fuzzy-search work limit; exact matching does not consume it. */
	maxMatchWork?: number;
}

const DEFAULT_MAX_CANDIDATES = 10_000;
const DEFAULT_MAX_MATCH_WORK = 64_000_000;
const SCORE_EPSILON = 1e-9;

/** The document contains too many competitive occurrences to anchor safely. */
export class TextQuoteAnchorBudgetExceededError extends Error {
	constructor() {
		super("The text-quote search exceeds its safe matching budget");
		this.name = "TextQuoteAnchorBudgetExceededError";
	}
}

export interface TextQuoteIndex {
	readonly text: string;
	/** Original UTF-16 offset for every boundary in `text`. */
	readonly originalOffsets: readonly number[];
}

/**
 * Normalize text for matching.
 * Handles differences in:
 * - Whitespace (collapses multiple spaces, normalizes line endings)
 * - Typography (curly quotes → straight, em-dashes → hyphens)
 * - Non-breaking spaces → regular spaces
 */
function normalizedCharacter(character: string): string {
	if (/[\u2018\u2019\u201A\u201B]/.test(character)) return "'";
	if (/[\u201C\u201D\u201E\u201F]/.test(character)) return '"';
	if (/[\u2013\u2014]/.test(character)) return "-";
	return character;
}

/** Normalize once while retaining O(1) mapping back to original offsets. */
export function createTextQuoteIndex(text: string): TextQuoteIndex {
	let normalized = "";
	const originalOffsets = [0];

	for (let originalOffset = 0; originalOffset < text.length; ) {
		const character = text[originalOffset]!;
		if (/\s/.test(character)) {
			do originalOffset++;
			while (originalOffset < text.length && /\s/.test(text[originalOffset]!));
			normalized += " ";
			originalOffsets.push(originalOffset);
			continue;
		}

		normalized += normalizedCharacter(character);
		originalOffset++;
		originalOffsets.push(originalOffset);
	}

	return { text: normalized, originalOffsets };
}

function normalizeText(text: string): string {
	return createTextQuoteIndex(text).text;
}

/**
 * Calculate the max errors allowed for a pattern based on error rate
 */
function maxErrorsForPattern(pattern: string, errorRate: number): number {
	if (errorRate === 0) return 0;
	// At minimum allow 2 errors for short patterns to handle typography differences
	return Math.max(2, Math.floor(pattern.length * errorRate));
}

/**
 * Find the best match for a text quote selector in a document.
 *
 * This uses a fuzzy matching algorithm similar to Hypothesis's approach:
 * 1. Search for the exact text with some error tolerance
 * 2. Use prefix/suffix context to disambiguate between multiple matches
 * 3. Score matches based on exact match quality and context alignment
 *
 * @param text - The document text to search in
 * @param selector - The text quote selector to find
 * @param options - Anchoring options
 * @returns The best match, or null if no acceptable match is found
 */
export function anchorTextQuote(
	text: string,
	selector: TextQuoteSelector,
	options: AnchorOptions = {},
): AnchorMatch | null {
	const result = resolveTextQuote(createTextQuoteIndex(text), selector, options);
	return result.status === "resolved" ? result.match : null;
}

export type TextQuoteResolution =
	| { status: "resolved"; match: AnchorMatch }
	| { status: "missing" | "ambiguous" };

/** Resolve without guessing between distinct, equally supported occurrences. */
export function resolveTextQuote(
	index: TextQuoteIndex,
	selector: TextQuoteSelector,
	options: AnchorOptions = {},
): TextQuoteResolution {
	const matches = candidateTextQuoteMatches(index, selector, options);
	if (matches.length === 0) return { status: "missing" };
	if (matches.length > 1) return { status: "ambiguous" };
	return { status: "resolved", match: matches[0]! };
}

/**
 * Return the best-scoring distinct occurrences. EPUB callers can use document
 * semantics to resolve a tie before deciding whether it remains ambiguous.
 * Fuzzy endpoint variants of one occurrence are represented only once.
 */
export function candidateTextQuoteMatches(
	normalized: TextQuoteIndex,
	selector: TextQuoteSelector,
	options: AnchorOptions = {},
): AnchorMatch[] {
	const {
		maxErrorRate = 0.1,
		maxContextErrorRate = 0.2,
		hint,
		maxCandidates = DEFAULT_MAX_CANDIDATES,
		maxMatchWork = DEFAULT_MAX_MATCH_WORK,
	} = options;
	if (!Number.isFinite(maxErrorRate) || maxErrorRate < 0 || maxErrorRate > 1) {
		throw new RangeError("maxErrorRate must be between 0 and 1");
	}
	if (
		!Number.isFinite(maxContextErrorRate) ||
		maxContextErrorRate < 0 ||
		maxContextErrorRate > 1
	) {
		throw new RangeError("maxContextErrorRate must be between 0 and 1");
	}
	if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
		throw new RangeError("maxCandidates must be a positive integer");
	}
	if (!Number.isSafeInteger(maxMatchWork) || maxMatchWork < 1) {
		throw new RangeError("maxMatchWork must be a positive safe integer");
	}
	if (hint !== undefined && !Number.isFinite(hint)) {
		throw new RangeError("hint must be finite");
	}

	// Reuse the normalized document while normalizing each small selector.
	const normalizedText = normalized.text;
	const normalizedExact = normalizeText(selector.exact);
	const normalizedPrefix = selector.prefix ? normalizeText(selector.prefix) : undefined;
	const normalizedSuffix = selector.suffix ? normalizeText(selector.suffix) : undefined;

	// Skip empty patterns
	if (normalizedExact.length === 0) {
		return [];
	}

	type NormalizedMatch = { start: number; end: number; errors: number };
	let bestMatches: NormalizedMatch[] = [];
	let bestScore = -Infinity;
	let candidateCount = 0;

	const considerMatch = (match: NormalizedMatch): void => {
		candidateCount++;
		if (candidateCount > maxCandidates) {
			throw new TextQuoteAnchorBudgetExceededError();
		}
		let score = 1 - match.errors / normalizedExact.length;

		// Score prefix match if available
		if (normalizedPrefix && normalizedPrefix.length > 0) {
			const prefixScore = scoreContextMatch(
				normalizedText,
				normalizedPrefix,
				match.start,
				"prefix",
				maxContextErrorRate,
			);
			score = score * 0.7 + prefixScore * 0.15;
		}

		// Score suffix match if available
		if (normalizedSuffix && normalizedSuffix.length > 0) {
			const suffixScore = scoreContextMatch(
				normalizedText,
				normalizedSuffix,
				match.end,
				"suffix",
				maxContextErrorRate,
			);
			score = score * 0.85 + suffixScore * 0.15;
		}

		// Apply proximity bonus if hint is provided
		if (hint !== undefined) {
			const originalStart = normalized.originalOffsets[match.start]!;
			const distance = Math.abs(originalStart - hint);
			const proximityBonus = Math.exp(-distance / 1000) * 0.1;
			score += proximityBonus;
		}

		if (score > bestScore + SCORE_EPSILON) {
			bestScore = score;
			bestMatches = [match];
		} else if (Math.abs(score - bestScore) <= SCORE_EPSILON) {
			bestMatches.push(match);
		}
	};

	// Generated selectors normally match exactly. Handle that common path without
	// constructing an array of every occurrence or invoking the fuzzy matcher.
	let exactStart = normalizedText.indexOf(normalizedExact);
	if (exactStart >= 0) {
		while (exactStart >= 0) {
			considerMatch({
				start: exactStart,
				end: exactStart + normalizedExact.length,
				errors: 0,
			});
			exactStart = normalizedText.indexOf(normalizedExact, exactStart + 1);
		}
	} else {
		const maxErrors = maxErrorsForPattern(normalizedExact, maxErrorRate);
		if (maxErrors === 0) return [];
		const work = normalizedText.length * Math.max(1, Math.ceil(maxErrors / 32));
		if (!Number.isSafeInteger(work) || work > maxMatchWork) {
			throw new TextQuoteAnchorBudgetExceededError();
		}
		const approximateMatches = search(normalizedText, normalizedExact, maxErrors);
		if (approximateMatches.length > maxCandidates) {
			throw new TextQuoteAnchorBudgetExceededError();
		}
		for (const match of approximateMatches) considerMatch(match);
	}

	if (bestScore < 0.5) return [];

	const distinctMatches: NormalizedMatch[] = [];
	const seenStarts = new Set<number>();
	for (const match of bestMatches) {
		// Approximate-string-match may return multiple equally good end offsets
		// for the same start. Keep its first (shortest) endpoint, but do not merge
		// exact overlapping occurrences or separate starts elsewhere in the text.
		if (seenStarts.has(match.start)) continue;
		seenStarts.add(match.start);
		distinctMatches.push(match);
	}

	return distinctMatches.map((match) => ({
		start: normalized.originalOffsets[match.start]!,
		end: normalized.originalOffsets[match.end]!,
		errors: match.errors,
		score: Math.min(1, bestScore),
	}));
}

/**
 * Score how well the context (prefix or suffix) matches around a position.
 */
function scoreContextMatch(
	text: string,
	context: string,
	position: number,
	type: "prefix" | "suffix",
	maxErrorRate: number,
): number {
	// Extract the relevant portion of text to search in
	const searchLength = Math.min(context.length * 2, 100);
	let searchText: string;
	let searchStart: number;

	if (type === "prefix") {
		searchStart = Math.max(0, position - searchLength);
		searchText = text.slice(searchStart, position);
	} else {
		searchStart = position;
		searchText = text.slice(position, position + searchLength);
	}

	if (searchText.length === 0) {
		return 0;
	}

	const maxErrors = maxErrorsForPattern(context, maxErrorRate);
	const matches = search(searchText, context, maxErrors);

	if (matches.length === 0) {
		return 0;
	}

	// Find the best context match (closest to the expected position)
	let bestMatch = matches[0]!;
	for (const match of matches) {
		if (type === "prefix") {
			// For prefix, prefer matches closer to the end (right before the exact match)
			if (
				match.end > bestMatch.end ||
				(match.end === bestMatch.end && match.errors < bestMatch.errors)
			) {
				bestMatch = match;
			}
		} else {
			// For suffix, prefer matches closer to the start (right after the exact match)
			if (
				match.start < bestMatch.start ||
				(match.start === bestMatch.start && match.errors < bestMatch.errors)
			) {
				bestMatch = match;
			}
		}
	}

	return 1 - bestMatch.errors / context.length;
}

interface DomTextNodePosition {
	readonly node: Text;
	readonly start: number;
	readonly end: number;
}

/** A reusable text/DOM offset index for one rendered section. */
export interface DomTextIndex {
	readonly text: string;
	readonly ownerDocument: Document;
	readonly nodePositions: readonly DomTextNodePosition[];
}

/** Walk a rendered section once so many selectors can share its DOM mapping. */
export function createDomTextIndex(root: Element): DomTextIndex {
	const ownerDocument = root.ownerDocument;
	const walker = ownerDocument.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
	const nodePositions: DomTextNodePosition[] = [];
	let text = "";
	let node: Text | null;

	while ((node = walker.nextNode() as Text | null)) {
		const nodeText = node.textContent ?? "";
		if (nodeText.length === 0) continue;
		const start = text.length;
		text += nodeText;
		nodePositions.push({ node, start, end: text.length });
	}

	return { text, ownerDocument, nodePositions };
}

function firstNodeEndingAfter(
	positions: readonly DomTextNodePosition[],
	offset: number,
	inclusive: boolean,
): DomTextNodePosition | undefined {
	let low = 0;
	let high = positions.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const end = positions[middle]!.end;
		if (inclusive ? end < offset : end <= offset) low = middle + 1;
		else high = middle;
	}
	return positions[low];
}

/** Convert original text offsets to a DOM Range without searching the text again. */
export function domRangeFromOffsets(index: DomTextIndex, start: number, end: number): Range | null {
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end <= start ||
		end > index.text.length
	) {
		return null;
	}
	const startPosition = firstNodeEndingAfter(index.nodePositions, start, false);
	const endPosition = firstNodeEndingAfter(index.nodePositions, end, true);
	if (!startPosition || !endPosition) return null;

	const range = index.ownerDocument.createRange();
	range.setStart(startPosition.node, start - startPosition.start);
	range.setEnd(endPosition.node, end - endPosition.start);
	return range;
}

/**
 * Find a text quote selector in a DOM element and return a Range.
 * This is a higher-level function that works with DOM nodes.
 *
 * @param root - The DOM element to search within
 * @param selector - The text quote selector to find
 * @param options - Anchoring options
 * @returns A DOM Range, or null if no match is found
 */
export function anchorTextQuoteToRange(
	root: Element,
	selector: TextQuoteSelector,
	options: AnchorOptions = {},
): Range | null {
	const index = createDomTextIndex(root);
	const match = anchorTextQuote(index.text, selector, options);
	return match ? domRangeFromOffsets(index, match.start, match.end) : null;
}
