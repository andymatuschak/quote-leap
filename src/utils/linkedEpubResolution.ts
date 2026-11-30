import { classifyEpubSemantics } from "../sources/epub/epubSemantics";
import type { TextQuoteSelectorFragment } from "./epubLinkParser";
import { MAX_QUOTED_PASSAGE_CHARACTERS } from "./sourceLimits";

export const MAX_LINKED_EPUB_SELECTORS = 100;
export const MAX_LINKED_SELECTOR_EXACT_CHARACTERS = MAX_QUOTED_PASSAGE_CHARACTERS;
export const MAX_LINKED_SELECTOR_CONTEXT_CHARACTERS = 256;
const MAX_LINKED_EPUB_SCAN_CHARACTERS = 5_000_000;
const MAX_LINKED_EPUB_MATCH_WORK = 64_000_000;
export const MAX_LINKED_EPUB_MATCH_CANDIDATES = 10_000;
const LEXICAL_TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;

export interface LinkedEpubCandidate {
	readonly cfi: string;
	readonly score: number;
	readonly contentPriority: number;
}

/** Prefer semantic body content among comparable matches; never break a tie by order. */
export function uniqueBestLinkedEpubCandidate(
	candidates: readonly LinkedEpubCandidate[],
): LinkedEpubCandidate | undefined {
	let bestScore = -Infinity;
	for (const candidate of candidates) bestScore = Math.max(bestScore, candidate.score);
	const competitive = candidates.filter((candidate) => bestScore - candidate.score <= 0.01);
	let bestPriority = -Infinity;
	for (const candidate of competitive) {
		bestPriority = Math.max(bestPriority, candidate.contentPriority);
	}
	let winner: LinkedEpubCandidate | undefined;
	for (const candidate of competitive) {
		if (candidate.contentPriority !== bestPriority) continue;
		if (winner && winner.cfi !== candidate.cfi) return undefined;
		winner = candidate;
	}
	return winner;
}

/** Stable identity for one text quote selector. */
export function textQuoteSelectorKey(selector: TextQuoteSelectorFragment): string {
	return `${selector.exact}\u0000${selector.prefix ?? ""}\u0000${selector.suffix ?? ""}`;
}

/** Reject selectors that could make anchoring disproportionately expensive. */
export function isSupportedLinkedEpubSelector(selector: TextQuoteSelectorFragment): boolean {
	const validLengths =
		typeof selector.exact === "string" &&
		selector.exact.trim().length > 0 &&
		selector.exact.length <= MAX_LINKED_SELECTOR_EXACT_CHARACTERS &&
		(selector.prefix === undefined ||
			(typeof selector.prefix === "string" &&
				selector.prefix.length <= MAX_LINKED_SELECTOR_CONTEXT_CHARACTERS)) &&
		(selector.suffix === undefined ||
			(typeof selector.suffix === "string" &&
				selector.suffix.length <= MAX_LINKED_SELECTOR_CONTEXT_CHARACTERS));
	if (!validLengths) return false;

	return (selector.exact.match(LEXICAL_TOKEN_PATTERN)?.length ?? 0) >= 3;
}

/**
 * Approximate-string-match scales with the searched text and the number of
 * error-vector blocks. Charge that work before invoking it.
 */
function estimatedMatchWork(textCharacters: number, selectorCharacters: number): number {
	const maxErrors = Math.max(2, Math.floor(selectorCharacters * 0.1));
	return textCharacters * Math.max(1, Math.ceil(maxErrors / 32));
}

/** Aggregate, monotonic budget for one full-book selector-resolution pass. */
export class LinkedEpubResolutionBudget {
	private scannedCharacters = 0;
	private matchWork = 0;

	constructor(
		private readonly maxScanCharacters = MAX_LINKED_EPUB_SCAN_CHARACTERS,
		private readonly maxMatchWork = MAX_LINKED_EPUB_MATCH_WORK,
	) {
		if (!Number.isSafeInteger(maxScanCharacters) || maxScanCharacters < 1) {
			throw new RangeError("maxScanCharacters must be a positive safe integer");
		}
		if (!Number.isSafeInteger(maxMatchWork) || maxMatchWork < 1) {
			throw new RangeError("maxMatchWork must be a positive safe integer");
		}
	}

	consumeSection(characters: number): boolean {
		if (!Number.isSafeInteger(characters) || characters < 0) return false;
		if (characters > this.maxScanCharacters - this.scannedCharacters) return false;
		this.scannedCharacters += characters;
		return true;
	}

	consumeMatch(textCharacters: number, selectorCharacters: number): boolean {
		if (
			!Number.isSafeInteger(textCharacters) ||
			textCharacters < 0 ||
			!Number.isSafeInteger(selectorCharacters) ||
			selectorCharacters < 1
		) {
			return false;
		}
		const work = estimatedMatchWork(textCharacters, selectorCharacters);
		if (!Number.isSafeInteger(work) || work > this.maxMatchWork - this.matchWork) return false;
		this.matchWork += work;
		return true;
	}
}

/** Store only resolutions known to have examined the complete book. */
export function cacheCleanSelectorResolutions(
	cache: Map<string, string | null>,
	selectors: readonly TextQuoteSelectorFragment[],
	resolved: ReadonlyMap<string, string>,
	cleanKeys: ReadonlySet<string>,
): void {
	for (const selector of selectors) {
		const key = textQuoteSelectorKey(selector);
		if (cleanKeys.has(key)) cache.set(key, resolved.get(key) ?? null);
	}
}

/** Prefer body content and demote EPUB spine entries declared non-linear. */
export function linkedEpubContentPriority(linear: boolean, range: Range): number {
	if (!linear) return -2;
	let node: Node | null = range.commonAncestorContainer;
	let element = node.nodeType === 1 ? (node as Element) : node.parentElement;
	while (element) {
		const epubTypes = [
			...(element.getAttribute("epub:type") ?? "").split(/\s+/),
			...(element.getAttributeNS("http://www.idpf.org/2007/ops", "type") ?? "").split(/\s+/),
		].filter(Boolean);
		const roles = (element.getAttribute("role") ?? "").split(/\s+/).filter(Boolean);
		const category = classifyEpubSemantics(epubTypes, roles);
		if (category === "backmatter" || category === "frontmatter" || category === "navigation") {
			return -1;
		}
		if (category === "bodymatter") return 1;
		element = element.parentElement;
	}
	return 0;
}
