import {
	findCompetitiveAlignments,
	type AlignmentCandidate,
	type AlignmentIgnoredRange,
	type AlignmentSourceSegment,
} from "./alignmentMatcher";
import type { SourceContentKind, SourceSemanticRange, SourceTextSegment } from "./sources/types";
import type { ExpansionMode, MatchResult } from "./types";

/** Configuration for whole-query approximate substring alignment. */
export interface MatcherConfig {
	/** Minimum number of lexical query tokens. */
	minWords: number;
	/** Minimum whole-query confidence, where 1 is an exact match. */
	scoreThreshold: number;
	/** Maximum confidence gap for treating a runner-up as competitive. */
	ambiguityScoreMargin: number;
	/** Prefer a sole main-body candidate over ancillary competitors. */
	preferMainBodyWhenAmbiguous: boolean;
	/** Maximum number of competitive candidates retained. */
	candidateLimit: number;
	/** How to expand the aligned passage for the resulting quotation. */
	expandTo: ExpansionMode;
}

/** Optional structural information supplied by rich source formats such as EPUB. */
export interface MatcherSourceContext {
	readonly segments?: readonly SourceTextSegment[];
	readonly semanticRanges?: readonly SourceSemanticRange[];
}

/** The search found more competitive locations than it could safely retain. */
export class MatchCandidatesTruncatedError extends Error {
	constructor(candidateLimit: number) {
		super(`More than ${candidateLimit} competitive match candidates were found`);
		this.name = "MatchCandidatesTruncatedError";
	}
}

interface SegmentMetadata {
	readonly contentKind: SourceContentKind;
}

const DEFAULT_CONFIG: MatcherConfig = {
	minWords: 3,
	scoreThreshold: 0.7,
	ambiguityScoreMargin: 0.05,
	preferMainBodyWhenAmbiguous: true,
	candidateLimit: 100,
	expandTo: "sentence",
};

interface ExpandedRange {
	text: string;
	start: number;
	end: number;
}

interface ParagraphBounds {
	start: number;
	end: number;
}

const NON_TERMINAL_ABBREVIATIONS = new Set([
	"dr",
	"fig",
	"ft",
	"mr",
	"mrs",
	"ms",
	"mt",
	"prof",
	"sr",
	"st",
	"vs",
]);
const CLOSING_SENTENCE_PUNCTUATION = /["'\u2019\u201d\u00bb)\]}]/;

function paragraphBounds(
	text: string,
	start: number,
	end: number,
	lowerBound: number,
	upperBound: number,
): ParagraphBounds {
	let paragraphStart = lowerBound;
	let paragraphEnd = upperBound;
	const blankLine = /\r?\n[\t ]*\r?\n/g;
	blankLine.lastIndex = lowerBound;
	let match: RegExpExecArray | null;
	while ((match = blankLine.exec(text)) !== null && match.index < upperBound) {
		const separatorEnd = match.index + match[0].length;
		if (separatorEnd <= start) {
			paragraphStart = separatorEnd;
			continue;
		}
		if (match.index >= end) {
			paragraphEnd = match.index;
			break;
		}
	}
	return { start: paragraphStart, end: paragraphEnd };
}

function periodFollowsAbbreviation(text: string, index: number, lowerBound: number): boolean {
	// Inspect only the word touching this period. Searching the entire paragraph
	// prefix once per sentence made expansion quadratic even after an exact match.
	let start = index;
	while (start > lowerBound) {
		const codeUnit = text.charCodeAt(start - 1);
		const previousUnit = text.charCodeAt(start - 2);
		const width =
			codeUnit >= 0xdc00 &&
			codeUnit <= 0xdfff &&
			previousUnit >= 0xd800 &&
			previousUnit <= 0xdbff
				? 2
				: 1;
		const previous = Math.max(lowerBound, start - width);
		if (!/\p{L}/u.test(text.slice(previous, start))) break;
		start = previous;
	}
	if (start === index) return false;
	// One preceding dot between letters establishes a dotted abbreviation; don't
	// rescan a potentially long chain such as a.b.c.d at every dot either.
	if (
		text[start - 1] === "." &&
		/\p{L}$/u.test(text.slice(Math.max(lowerBound, start - 3), start - 1))
	)
		return true;
	const token = text.slice(start, index).toLowerCase();
	return token.length === 1 || NON_TERMINAL_ABBREVIATIONS.has(token);
}

function sentenceBoundaryEnd(
	text: string,
	index: number,
	lowerBound: number,
	upperBound: number,
	ignored: readonly AlignmentIgnoredRange[],
): number | null {
	const character = text[index];
	if (!character || !/[.!?]/.test(character)) return null;
	if (character === "." && periodFollowsAbbreviation(text, index, lowerBound)) return null;

	let boundaryEnd = index + 1;
	let advanced = true;
	while (boundaryEnd < upperBound && advanced) {
		advanced = false;
		while (
			boundaryEnd < upperBound &&
			CLOSING_SENTENCE_PUNCTUATION.test(text[boundaryEnd] ?? "")
		) {
			boundaryEnd++;
			advanced = true;
		}
		const ignoredAtBoundary = ignored.find(
			(range) => range.startOffset <= boundaryEnd && range.endOffset > boundaryEnd,
		);
		if (ignoredAtBoundary) {
			boundaryEnd = Math.min(upperBound, ignoredAtBoundary.endOffset);
			advanced = true;
		}
	}
	if (boundaryEnd < upperBound && !/\s/.test(text[boundaryEnd] ?? "")) return null;
	return boundaryEnd;
}

function trimmedRange(text: string, start: number, end: number): ExpandedRange {
	const untrimmed = text.slice(start, end);
	const leadingWhitespace = untrimmed.length - untrimmed.trimStart().length;
	const trailingWhitespace = untrimmed.length - untrimmed.trimEnd().length;
	const trimmedStart = start + leadingWhitespace;
	const trimmedEnd = end - trailingWhitespace;
	return {
		text: text.slice(trimmedStart, trimmedEnd),
		start: trimmedStart,
		end: trimmedEnd,
	};
}

function expandToSentences(
	text: string,
	start: number,
	end: number,
	lowerBound: number,
	upperBound: number,
	ignored: readonly AlignmentIgnoredRange[],
): ExpandedRange {
	const paragraph = paragraphBounds(text, start, end, lowerBound, upperBound);
	let sentenceStart = paragraph.start;
	for (let i = paragraph.start; i < start; i++) {
		const boundaryEnd = sentenceBoundaryEnd(text, i, paragraph.start, paragraph.end, ignored);
		if (boundaryEnd !== null && boundaryEnd <= start) sentenceStart = boundaryEnd;
	}

	let sentenceEnd = paragraph.end;
	for (let i = end; i < paragraph.end; i++) {
		const boundaryEnd = sentenceBoundaryEnd(text, i, paragraph.start, paragraph.end, ignored);
		if (boundaryEnd !== null) {
			sentenceEnd = boundaryEnd;
			break;
		}
	}

	return trimmedRange(text, sentenceStart, sentenceEnd);
}

function expandToParagraph(
	text: string,
	start: number,
	end: number,
	lowerBound: number,
	upperBound: number,
): ExpandedRange {
	const paragraph = paragraphBounds(text, start, end, lowerBound, upperBound);
	return trimmedRange(text, paragraph.start, paragraph.end);
}

function clamp(value: number, minimum: number, maximum: number): number {
	return Math.min(maximum, Math.max(minimum, value));
}

function alignmentSegments(
	segments: readonly SourceTextSegment[] | undefined,
): readonly AlignmentSourceSegment<SegmentMetadata>[] | undefined {
	if (!segments) return undefined;
	return segments
		.filter(
			(segment) =>
				segment.contentKind !== "navigation" && segment.endOffset > segment.startOffset,
		)
		.map((segment) => ({
			startOffset: segment.startOffset,
			endOffset: segment.endOffset,
			metadata: {
				contentKind: segment.contentKind,
			},
		}));
}

function ignoredRanges(
	ranges: readonly SourceSemanticRange[] | undefined,
): AlignmentIgnoredRange[] {
	if (!ranges) return [];
	const ignored = ranges
		.filter((range) => range.ignoreForMatching && range.endOffset > range.startOffset)
		.map((range) => ({ startOffset: range.startOffset, endOffset: range.endOffset }))
		.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);

	const merged: AlignmentIgnoredRange[] = [];
	for (const range of ignored) {
		const previous = merged[merged.length - 1];
		if (previous && range.startOffset <= previous.endOffset) {
			merged[merged.length - 1] = {
				startOffset: previous.startOffset,
				endOffset: Math.max(previous.endOffset, range.endOffset),
			};
		} else {
			merged.push(range);
		}
	}
	return merged;
}

function textExcludingRanges(
	source: string,
	start: number,
	end: number,
	ranges: readonly AlignmentIgnoredRange[],
): string {
	const parts: string[] = [];
	let cursor = start;
	for (const range of ranges) {
		if (range.endOffset <= cursor) continue;
		if (range.startOffset >= end) break;
		parts.push(source.slice(cursor, Math.max(cursor, range.startOffset)));
		cursor = Math.min(end, Math.max(cursor, range.endOffset));
	}
	parts.push(source.slice(cursor, end));
	// Extraction already collapses horizontal whitespace, so a doubled space here
	// can only have been exposed by removing an inline marker.
	return parts.join("").replace(/[\t ]{2,}/g, " ");
}

function candidateContentKind(
	candidate: AlignmentCandidate<SegmentMetadata>,
	ranges: readonly SourceSemanticRange[] | undefined,
): SourceContentKind {
	if (!ranges || ranges.length === 0) {
		return candidate.segment?.metadata?.contentKind ?? "unknown";
	}

	const overlapByKind = new Map<SourceContentKind, number>();
	for (const range of ranges) {
		if (range.ignoreForMatching) continue;
		const overlap =
			Math.min(candidate.endOffset, range.endOffset) -
			Math.max(candidate.startOffset, range.startOffset);
		if (overlap <= 0) continue;
		overlapByKind.set(range.contentKind, (overlapByKind.get(range.contentKind) ?? 0) + overlap);
	}

	if (overlapByKind.size === 0) {
		return candidate.segment?.metadata?.contentKind ?? "unknown";
	}
	const ranked = [...overlapByKind.entries()].sort((a, b) => b[1] - a[1]);
	if (ranked.length > 1 && ranked[0]![1] === ranked[1]![1]) return "unknown";
	return ranked[0]![0];
}

function preferMainBodyCandidate(
	candidates: readonly AlignmentCandidate<SegmentMetadata>[],
	ranges: readonly SourceSemanticRange[] | undefined,
): readonly AlignmentCandidate<SegmentMetadata>[] {
	if (candidates.length < 2) return candidates;
	const classified = candidates.map((candidate) => ({
		candidate,
		contentKind: candidateContentKind(candidate, ranges),
	}));
	const main = classified.filter(({ contentKind }) => contentKind === "main");
	if (
		main.length === 1 &&
		classified.every(({ contentKind }) => contentKind === "main" || contentKind === "ancillary")
	) {
		return [main[0]!.candidate];
	}
	return candidates;
}

/**
 * Find source passages that competitively align with the complete query.
 *
 * Unlike the previous prefix shortcut, every query token must be explained by
 * a match, spelling substitution, insertion, deletion, or bounded split/merge.
 */
export function findMatches(
	query: string,
	source: string,
	config: Partial<MatcherConfig> = {},
	context: MatcherSourceContext = {},
): MatchResult[] {
	const cfg = { ...DEFAULT_CONFIG, ...config };
	const scoreThreshold = clamp(cfg.scoreThreshold, 0, 1);
	const segments = alignmentSegments(context.segments);
	const excludedRanges = ignoredRanges(context.semanticRanges);
	const result = findCompetitiveAlignments<SegmentMetadata>(query, source, {
		segments,
		ignoredSourceRanges: excludedRanges,
		minQueryTokens: cfg.minWords,
		maxNormalizedCost: 1 - scoreThreshold,
		competitiveNormalizedCostMargin: clamp(cfg.ambiguityScoreMargin, 0, 1),
		candidateLimit: cfg.candidateLimit,
	});

	if (result.truncated) {
		throw new MatchCandidatesTruncatedError(cfg.candidateLimit);
	}

	const selected = cfg.preferMainBodyWhenAmbiguous
		? preferMainBodyCandidate(result.candidates, context.semanticRanges)
		: result.candidates;
	const passages = new Map<string, MatchResult>();
	for (const candidate of selected) {
		const lowerBound = candidate.segment?.startOffset ?? 0;
		const upperBound = candidate.segment?.endOffset ?? source.length;
		const expanded =
			cfg.expandTo === "paragraph"
				? expandToParagraph(
						source,
						candidate.startOffset,
						candidate.endOffset,
						lowerBound,
						upperBound,
					)
				: expandToSentences(
						source,
						candidate.startOffset,
						candidate.endOffset,
						lowerBound,
						upperBound,
						excludedRanges,
					);
		const key = `${expanded.start}:${expanded.end}`;
		if (passages.has(key)) continue;
		passages.set(key, {
			passageText: textExcludingRanges(source, expanded.start, expanded.end, excludedRanges),
			passageStart: expanded.start,
			passageEnd: expanded.end,
		});
	}
	return [...passages.values()];
}
