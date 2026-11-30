/** A word token whose offsets address the original UTF-16 string. */
export interface AlignmentToken {
	readonly text: string;
	readonly normalized: string;
	readonly startOffset: number;
	readonly endOffset: number;
}

/**
 * A structural range in the source. Alignments never cross segment boundaries.
 * Metadata is deliberately opaque so an EPUB parser can attach semantics without
 * coupling the matcher to EPUB.
 */
export interface AlignmentSourceSegment<TMetadata = unknown> {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly id?: string;
	readonly metadata?: TMetadata;
}

/** Source characters (for example, superscript note markers) omitted from matching. */
export interface AlignmentIgnoredRange {
	readonly startOffset: number;
	readonly endOffset: number;
}

type AlignmentOperationType =
	| "match"
	| "substitution"
	| "insertion"
	| "deletion"
	| "split"
	| "merge";

/**
 * One edit in the fitted alignment. Insertions are words present only in the
 * query; deletions are source words omitted by the query. A split is two query
 * tokens fitted to one source token; a merge is the converse.
 */
interface AlignmentOperation {
	readonly type: AlignmentOperationType;
	readonly cost: number;
	readonly queryText: string;
	readonly sourceText: string;
	readonly queryStartOffset: number;
	readonly queryEndOffset: number;
	readonly sourceStartOffset: number;
	readonly sourceEndOffset: number;
}

export interface AlignmentCandidate<TMetadata = unknown> {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly matchedText: string;
	readonly totalCost: number;
	readonly normalizedCost: number;
	readonly queryTokenCount: number;
	readonly sourceTokenCount: number;
	readonly exactQueryTokenCount: number;
	readonly operations: readonly AlignmentOperation[];
	readonly segment?: AlignmentSourceSegment<TMetadata>;
}

export interface AlignmentSearchResult<TMetadata = unknown> {
	readonly queryTokens: readonly AlignmentToken[];
	readonly candidates: readonly AlignmentCandidate<TMetadata>[];
	readonly bestNormalizedCost: number | null;
	readonly competitiveNormalizedCostLimit: number | null;
	readonly truncated: boolean;
}

export interface AlignmentMatcherOptions<TMetadata = unknown> {
	readonly segments?: readonly AlignmentSourceSegment<TMetadata>[];
	readonly ignoredSourceRanges?: readonly AlignmentIgnoredRange[];
	readonly minQueryTokens?: number;
	readonly maxNormalizedCost?: number;
	readonly competitiveNormalizedCostMargin?: number;
	readonly insertionCost?: number;
	readonly deletionCost?: number;
	readonly splitMergeCost?: number;
	readonly candidateLimit?: number;
	readonly maxQueryTokens?: number;
	readonly maxSourceTokens?: number;
	readonly maxAlignmentCells?: number;
	readonly substitutionCost?: (queryNormalized: string, sourceNormalized: string) => number;
}

const DEFAULTS = {
	minQueryTokens: 3,
	maxNormalizedCost: 0.4,
	competitiveNormalizedCostMargin: 0.1,
	insertionCost: 1,
	deletionCost: 1,
	splitMergeCost: 0.25,
	candidateLimit: 100,
	maxQueryTokens: 250,
	maxSourceTokens: 500_000,
	maxAlignmentCells: 5_000_000,
} as const;

const MAX_QUERY_CHARACTERS = 50_000;
const MAX_SOURCE_CHARACTERS = 10_000_000;
const MAX_ALIGNMENT_TOKEN_CHARACTERS = 256;
const MAX_FUZZY_TOKEN_CHARACTERS = 64;
const MAX_SUBSTITUTION_CACHE_ENTRIES = 10_000;
const MAX_SUBSTITUTION_CALCULATIONS = 500_000;
const MAX_SUBSTITUTION_CHARACTER_CELLS = 25_000_000;
const APOSTROPHES_AND_JOINERS = /['\u2018\u2019\u02bb\u02bc\uff07\u00ad\u2060]/gu;
const TOKEN_PATTERN =
	/[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}]|['\u2018\u2019\u02bb\u02bc\uff07\u00ad\u2060](?=[\p{L}\p{N}]))*/gu;
const EPSILON = 1e-9;

/** The matcher would exceed its bounded in-memory work area. */
export class AlignmentBudgetExceededError extends Error {
	constructor() {
		super("The quotation or source section is too large for fuzzy matching");
		this.name = "AlignmentBudgetExceededError";
	}
}

function appendAlignmentTokens(
	tokens: AlignmentToken[],
	text: string,
	baseOffset: number,
	maxTokens: number,
): void {
	for (const match of text.matchAll(TOKEN_PATTERN)) {
		const original = match[0];
		const start = match.index;
		if (start === undefined) continue;
		if (tokens.length >= maxTokens || original.length > MAX_ALIGNMENT_TOKEN_CHARACTERS) {
			throw new AlignmentBudgetExceededError();
		}
		tokens.push({
			text: original,
			normalized: original
				.normalize("NFKC")
				.toLowerCase()
				.replace(APOSTROPHES_AND_JOINERS, ""),
			startOffset: baseOffset + start,
			endOffset: baseOffset + start + original.length,
		});
	}
}

/**
 * Tokenize Unicode words while preserving offsets into the unnormalized input.
 * NFKC handles compatibility forms; apostrophe and discretionary joiner variants
 * are removed so typography does not create a word error.
 */
export function tokenizeForAlignment(text: string, baseOffset = 0): AlignmentToken[] {
	const tokens: AlignmentToken[] = [];
	appendAlignmentTokens(tokens, text, baseOffset, Number.POSITIVE_INFINITY);
	return tokens;
}

function levenshteinDistance(a: string, b: string): number {
	if (a === b) return 0;
	const aCharacters = [...a];
	const bCharacters = [...b];
	if (aCharacters.length === 0) return bCharacters.length;
	if (bCharacters.length === 0) return aCharacters.length;
	let previous = Array.from({ length: bCharacters.length + 1 }, (_, index) => index);
	for (let i = 1; i <= aCharacters.length; i++) {
		const current = new Array<number>(bCharacters.length + 1);
		current[0] = i;
		for (let j = 1; j <= bCharacters.length; j++) {
			current[j] = Math.min(
				current[j - 1]! + 1,
				previous[j]! + 1,
				previous[j - 1]! + (aCharacters[i - 1] === bCharacters[j - 1] ? 0 : 1),
			);
		}
		previous = current;
	}
	return previous[bCharacters.length]!;
}

/** Fractional spelling errors remain cheaper than unrelated word substitutions. */
function defaultWordSubstitutionCost(queryNormalized: string, sourceNormalized: string): number {
	if (queryNormalized === sourceNormalized) return 0;
	const maxLength = Math.max([...queryNormalized].length, [...sourceNormalized].length);
	if (maxLength === 0) return 0;
	if (maxLength > MAX_FUZZY_TOKEN_CHARACTERS) return 1;
	const errorRate = levenshteinDistance(queryNormalized, sourceNormalized) / maxLength;
	// Preserve cheap spelling corrections, but treat lexically unrelated words as
	// whole-word ASR substitutions. Otherwise many weak character similarities can
	// collectively outscore the correct insertion/deletion alignment.
	return errorRate <= 0.5 ? Math.max(0.2, errorRate) : 1;
}

const enum Direction {
	Stop,
	Diagonal,
	Insertion,
	Deletion,
	Split,
	Merge,
}

interface ResolvedOptions<TMetadata> {
	segments: readonly AlignmentSourceSegment<TMetadata>[];
	ignoredSourceRanges: readonly AlignmentIgnoredRange[];
	minQueryTokens: number;
	maxNormalizedCost: number;
	competitiveNormalizedCostMargin: number;
	insertionCost: number;
	deletionCost: number;
	splitMergeCost: number;
	candidateLimit: number;
	maxQueryTokens: number;
	maxSourceTokens: number;
	maxAlignmentCells: number;
	substitutionCost: (queryNormalized: string, sourceNormalized: string) => number;
}

function requireNonnegative(name: string, value: number): number {
	if (!Number.isFinite(value) || value < 0)
		throw new RangeError(`${name} must be a finite nonnegative number`);
	return value;
}

function requirePositive(name: string, value: number): number {
	if (!Number.isFinite(value) || value <= 0)
		throw new RangeError(`${name} must be a finite positive number`);
	return value;
}

function resolveOptions<TMetadata>(
	source: string,
	options: AlignmentMatcherOptions<TMetadata>,
): ResolvedOptions<TMetadata> {
	const segments = options.segments ?? [{ startOffset: 0, endOffset: source.length }];
	let previousEnd = 0;
	for (const [index, segment] of segments.entries()) {
		if (
			!Number.isInteger(segment.startOffset) ||
			!Number.isInteger(segment.endOffset) ||
			segment.startOffset < 0 ||
			segment.endOffset < segment.startOffset ||
			segment.endOffset > source.length
		) {
			throw new RangeError(`segments[${index}] has invalid source offsets`);
		}
		if (index > 0 && segment.startOffset < previousEnd) {
			throw new RangeError("segments must be ordered and non-overlapping");
		}
		previousEnd = segment.endOffset;
	}
	const ignoredSourceRanges = options.ignoredSourceRanges ?? [];
	previousEnd = 0;
	for (const [index, range] of ignoredSourceRanges.entries()) {
		if (
			!Number.isInteger(range.startOffset) ||
			!Number.isInteger(range.endOffset) ||
			range.startOffset < 0 ||
			range.endOffset <= range.startOffset ||
			range.endOffset > source.length
		) {
			throw new RangeError(`ignoredSourceRanges[${index}] has invalid source offsets`);
		}
		if (index > 0 && range.startOffset < previousEnd) {
			throw new RangeError("ignoredSourceRanges must be ordered and non-overlapping");
		}
		previousEnd = range.endOffset;
	}
	const minQueryTokens = options.minQueryTokens ?? DEFAULTS.minQueryTokens;
	const candidateLimit = options.candidateLimit ?? DEFAULTS.candidateLimit;
	const maxQueryTokens = options.maxQueryTokens ?? DEFAULTS.maxQueryTokens;
	const maxSourceTokens = options.maxSourceTokens ?? DEFAULTS.maxSourceTokens;
	const maxAlignmentCells = options.maxAlignmentCells ?? DEFAULTS.maxAlignmentCells;
	if (!Number.isInteger(minQueryTokens) || minQueryTokens < 1)
		throw new RangeError("minQueryTokens must be a positive integer");
	if (!Number.isInteger(candidateLimit) || candidateLimit < 1)
		throw new RangeError("candidateLimit must be a positive integer");
	if (!Number.isInteger(maxQueryTokens) || maxQueryTokens < 1)
		throw new RangeError("maxQueryTokens must be a positive integer");
	if (!Number.isInteger(maxSourceTokens) || maxSourceTokens < 1)
		throw new RangeError("maxSourceTokens must be a positive integer");
	if (!Number.isInteger(maxAlignmentCells) || maxAlignmentCells < 1)
		throw new RangeError("maxAlignmentCells must be a positive integer");
	return {
		segments,
		ignoredSourceRanges,
		minQueryTokens,
		maxNormalizedCost: requireNonnegative(
			"maxNormalizedCost",
			options.maxNormalizedCost ?? DEFAULTS.maxNormalizedCost,
		),
		competitiveNormalizedCostMargin: requireNonnegative(
			"competitiveNormalizedCostMargin",
			options.competitiveNormalizedCostMargin ?? DEFAULTS.competitiveNormalizedCostMargin,
		),
		insertionCost: requirePositive(
			"insertionCost",
			options.insertionCost ?? DEFAULTS.insertionCost,
		),
		deletionCost: requirePositive(
			"deletionCost",
			options.deletionCost ?? DEFAULTS.deletionCost,
		),
		splitMergeCost: requireNonnegative(
			"splitMergeCost",
			options.splitMergeCost ?? DEFAULTS.splitMergeCost,
		),
		candidateLimit,
		maxQueryTokens,
		maxSourceTokens,
		maxAlignmentCells,
		substitutionCost: options.substitutionCost ?? defaultWordSubstitutionCost,
	};
}

interface SourceTokenCache {
	readonly source: string;
	readonly ignoredRangesKey: string;
	readonly tokens?: readonly AlignmentToken[];
	readonly exceededMaxTokens?: number;
}

let sourceTokenCache: SourceTokenCache | null = null;

/** Release the batch-local source token cache after quote processing finishes. */
export function clearAlignmentSourceCache(): void {
	sourceTokenCache = null;
}

function sourceTokensExcluding(
	source: string,
	ignoredRanges: readonly AlignmentIgnoredRange[],
	maxTokens: number,
): readonly AlignmentToken[] {
	const ignoredRangesKey = ignoredRanges
		.map((range) => `${range.startOffset}:${range.endOffset}`)
		.join(",");
	if (
		sourceTokenCache?.source === source &&
		sourceTokenCache.ignoredRangesKey === ignoredRangesKey
	) {
		if (
			(sourceTokenCache.tokens && sourceTokenCache.tokens.length > maxTokens) ||
			(sourceTokenCache.exceededMaxTokens !== undefined &&
				maxTokens <= sourceTokenCache.exceededMaxTokens)
		) {
			throw new AlignmentBudgetExceededError();
		}
		if (sourceTokenCache.tokens) return sourceTokenCache.tokens;
	}
	const tokens: AlignmentToken[] = [];
	try {
		let cursor = 0;
		for (const range of ignoredRanges) {
			appendAlignmentTokens(
				tokens,
				source.slice(cursor, range.startOffset),
				cursor,
				maxTokens,
			);
			cursor = range.endOffset;
		}
		appendAlignmentTokens(tokens, source.slice(cursor), cursor, maxTokens);
	} catch (error) {
		if (error instanceof AlignmentBudgetExceededError) {
			sourceTokenCache = {
				source,
				ignoredRangesKey,
				exceededMaxTokens: maxTokens,
			};
		}
		throw error;
	}
	sourceTokenCache = { source, ignoredRangesKey, tokens };
	return tokens;
}

function lowerBoundTokenOffset(tokens: readonly AlignmentToken[], offset: number): number {
	let low = 0;
	let high = tokens.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (tokens[middle]!.startOffset < offset) low = middle + 1;
		else high = middle;
	}
	return low;
}

function tokensInSegment(
	tokens: readonly AlignmentToken[],
	segment: AlignmentSourceSegment,
): readonly AlignmentToken[] {
	const start = lowerBoundTokenOffset(tokens, segment.startOffset);
	const end = lowerBoundTokenOffset(tokens, segment.endOffset);
	return tokens.slice(start, end).filter((token) => token.endOffset <= segment.endOffset);
}

function cachedSubstitutionCost(
	calculate: (queryNormalized: string, sourceNormalized: string) => number,
): (queryNormalized: string, sourceNormalized: string) => number {
	const cache = new Map<string, number>();
	let calculations = 0;
	let characterCells = 0;
	return (queryNormalized, sourceNormalized) => {
		const key = `${queryNormalized}\u0000${sourceNormalized}`;
		const cached = cache.get(key);
		if (cached !== undefined) return cached;
		calculations++;
		if (calculations > MAX_SUBSTITUTION_CALCULATIONS) {
			throw new AlignmentBudgetExceededError();
		}
		if (calculate === defaultWordSubstitutionCost) {
			const queryCharacters = [...queryNormalized].length;
			const sourceCharacters = [...sourceNormalized].length;
			if (Math.max(queryCharacters, sourceCharacters) <= MAX_FUZZY_TOKEN_CHARACTERS) {
				characterCells += (queryCharacters + 1) * (sourceCharacters + 1);
				if (characterCells > MAX_SUBSTITUTION_CHARACTER_CELLS) {
					throw new AlignmentBudgetExceededError();
				}
			}
		}
		const cost = requireNonnegative(
			"substitutionCost result",
			calculate(queryNormalized, sourceNormalized),
		);
		if (cache.size >= MAX_SUBSTITUTION_CACHE_ENTRIES) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.set(key, cost);
		return cost;
	};
}

function splitTransitionCost(lexicalCost: number, options: ResolvedOptions<unknown>): number {
	const combined = options.splitMergeCost + lexicalCost;
	return lexicalCost <= 0.25 ? combined : Math.max(options.insertionCost, combined);
}

function mergeTransitionCost(lexicalCost: number, options: ResolvedOptions<unknown>): number {
	const combined = options.splitMergeCost + lexicalCost;
	return lexicalCost <= 0.25 ? combined : Math.max(options.deletionCost, combined);
}

function cursorOffset(tokens: readonly AlignmentToken[], index: number, fallback: number): number {
	return tokens[index]?.startOffset ?? tokens[index - 1]?.endOffset ?? fallback;
}

interface AlignmentEndpoint {
	end: number;
	totalCost: number;
	exactEvidence: number;
}

interface SegmentAlignmentResult<TMetadata> {
	candidates: AlignmentCandidate<TMetadata>[];
	/** Best score omitted solely because the bounded endpoint heap was full. */
	omittedBestNormalizedCost: number | null;
}

function compareEndpoints(a: AlignmentEndpoint, b: AlignmentEndpoint): number {
	return a.totalCost - b.totalCost || b.exactEvidence - a.exactEvidence || a.end - b.end;
}

/** Add to a max-heap whose root is the worst retained endpoint. */
function pushEndpoint(heap: AlignmentEndpoint[], endpoint: AlignmentEndpoint): void {
	heap.push(endpoint);
	let index = heap.length - 1;
	while (index > 0) {
		const parent = (index - 1) >>> 1;
		if (compareEndpoints(heap[parent]!, heap[index]!) >= 0) break;
		[heap[parent], heap[index]] = [heap[index]!, heap[parent]!];
		index = parent;
	}
}

function restoreEndpointHeap(heap: AlignmentEndpoint[]): void {
	let index = 0;
	while (true) {
		const left = index * 2 + 1;
		if (left >= heap.length) return;
		const right = left + 1;
		const worseChild =
			right < heap.length && compareEndpoints(heap[right]!, heap[left]!) > 0 ? right : left;
		if (compareEndpoints(heap[index]!, heap[worseChild]!) >= 0) return;
		[heap[index], heap[worseChild]] = [heap[worseChild]!, heap[index]!];
		index = worseChild;
	}
}

function operation(
	type: AlignmentOperationType,
	cost: number,
	query: string,
	source: string,
	queryTokens: readonly AlignmentToken[],
	sourceTokens: readonly AlignmentToken[],
	queryStart: number,
	queryEnd: number,
	sourceStart: number,
	sourceEnd: number,
	segmentStart: number,
): AlignmentOperation {
	const queryStartOffset = cursorOffset(queryTokens, queryStart, query.length);
	const queryEndOffset =
		queryStart === queryEnd ? queryStartOffset : queryTokens[queryEnd - 1]!.endOffset;
	const sourceStartOffset = cursorOffset(sourceTokens, sourceStart, segmentStart);
	const sourceEndOffset =
		sourceStart === sourceEnd ? sourceStartOffset : sourceTokens[sourceEnd - 1]!.endOffset;
	return {
		type,
		cost,
		queryText: query.slice(queryStartOffset, queryEndOffset),
		sourceText: source.slice(sourceStartOffset, sourceEndOffset),
		queryStartOffset,
		queryEndOffset,
		sourceStartOffset,
		sourceEndOffset,
	};
}

function alignSegment<TMetadata>(
	query: string,
	source: string,
	queryTokens: readonly AlignmentToken[],
	sourceTokens: readonly AlignmentToken[],
	segment: AlignmentSourceSegment<TMetadata>,
	options: ResolvedOptions<TMetadata>,
	substitutionCost: (queryNormalized: string, sourceNormalized: string) => number,
): SegmentAlignmentResult<TMetadata> {
	const rows = queryTokens.length + 1;
	const columns = sourceTokens.length + 1;
	if (sourceTokens.length === 0) {
		return { candidates: [], omittedBestNormalizedCost: null };
	}
	const costs = new Float64Array(rows * columns);
	const exactEvidence = new Uint32Array(rows * columns);
	const directions = new Uint8Array(rows * columns);
	const cell = (i: number, j: number): number => i * columns + j;

	for (let i = 1; i < rows; i++) {
		costs[cell(i, 0)] = i * options.insertionCost;
		directions[cell(i, 0)] = Direction.Insertion;
	}
	for (let i = 1; i < rows; i++) {
		for (let j = 1; j < columns; j++) {
			const q = queryTokens[i - 1]!;
			const s = sourceTokens[j - 1]!;
			const diagonalLexicalCost = substitutionCost(q.normalized, s.normalized);
			let best = costs[cell(i - 1, j - 1)]! + diagonalLexicalCost;
			let bestEvidence =
				exactEvidence[cell(i - 1, j - 1)]! + (q.normalized === s.normalized ? 1 : 0);
			let direction = Direction.Diagonal;
			const consider = (
				cost: number,
				evidence: number,
				candidateDirection: Direction,
			): void => {
				if (
					cost < best - EPSILON ||
					(Math.abs(cost - best) <= EPSILON && evidence > bestEvidence)
				) {
					best = cost;
					bestEvidence = evidence;
					direction = candidateDirection;
				}
			};
			consider(
				costs[cell(i - 1, j)]! + options.insertionCost,
				exactEvidence[cell(i - 1, j)]!,
				Direction.Insertion,
			);
			consider(
				costs[cell(i, j - 1)]! + options.deletionCost,
				exactEvidence[cell(i, j - 1)]!,
				Direction.Deletion,
			);
			if (i >= 2) {
				const joinedQuery = queryTokens[i - 2]!.normalized + q.normalized;
				const lexicalCost = substitutionCost(joinedQuery, s.normalized);
				consider(
					costs[cell(i - 2, j - 1)]! + splitTransitionCost(lexicalCost, options),
					exactEvidence[cell(i - 2, j - 1)]! + (joinedQuery === s.normalized ? 2 : 0),
					Direction.Split,
				);
			}
			if (j >= 2) {
				const joinedSource = sourceTokens[j - 2]!.normalized + s.normalized;
				const lexicalCost = substitutionCost(q.normalized, joinedSource);
				consider(
					costs[cell(i - 1, j - 2)]! + mergeTransitionCost(lexicalCost, options),
					exactEvidence[cell(i - 1, j - 2)]! + (q.normalized === joinedSource ? 1 : 0),
					Direction.Merge,
				);
			}
			costs[cell(i, j)] = best;
			exactEvidence[cell(i, j)] = bestEvidence;
			directions[cell(i, j)] = direction;
		}
	}

	let bestSegmentNormalizedCost = Number.POSITIVE_INFINITY;
	for (let end = 1; end < columns; end++) {
		bestSegmentNormalizedCost = Math.min(
			bestSegmentNormalizedCost,
			costs[cell(queryTokens.length, end)]! / queryTokens.length,
		);
	}
	if (bestSegmentNormalizedCost > options.maxNormalizedCost + EPSILON) {
		return { candidates: [], omittedBestNormalizedCost: null };
	}
	const tracebackNormalizedCostLimit =
		bestSegmentNormalizedCost <= EPSILON
			? 0
			: Math.min(
					options.maxNormalizedCost,
					bestSegmentNormalizedCost + options.competitiveNormalizedCostMargin,
				);
	const endpointCapacity = options.candidateLimit + 1;
	const endpoints: AlignmentEndpoint[] = [];
	let omittedBestNormalizedCost: number | null = null;
	for (let end = 1; end < columns; end++) {
		const totalCost = costs[cell(queryTokens.length, end)]!;
		if (totalCost / queryTokens.length > tracebackNormalizedCostLimit + EPSILON) continue;
		const endpointEvidence = exactEvidence[cell(queryTokens.length, end)]!;
		const endpoint = { end, totalCost, exactEvidence: endpointEvidence };
		if (endpoints.length < endpointCapacity) {
			pushEndpoint(endpoints, endpoint);
		} else if (compareEndpoints(endpoint, endpoints[0]!) < 0) {
			const omittedCost = endpoints[0]!.totalCost / queryTokens.length;
			omittedBestNormalizedCost = Math.min(
				omittedBestNormalizedCost ?? Number.POSITIVE_INFINITY,
				omittedCost,
			);
			endpoints[0] = endpoint;
			restoreEndpointHeap(endpoints);
		} else {
			omittedBestNormalizedCost = Math.min(
				omittedBestNormalizedCost ?? Number.POSITIVE_INFINITY,
				totalCost / queryTokens.length,
			);
		}
	}

	const candidates: AlignmentCandidate<TMetadata>[] = [];
	for (const endpoint of endpoints.sort(compareEndpoints)) {
		const { end, totalCost, exactEvidence: endpointExactEvidence } = endpoint;
		let i = queryTokens.length;
		let j = end;
		const reversed: AlignmentOperation[] = [];
		while (i > 0) {
			const direction = directions[cell(i, j)] as Direction;
			if (direction === Direction.Stop) break;
			if (direction === Direction.Diagonal) {
				const cost = substitutionCost(
					queryTokens[i - 1]!.normalized,
					sourceTokens[j - 1]!.normalized,
				);
				reversed.push(
					operation(
						queryTokens[i - 1]!.normalized === sourceTokens[j - 1]!.normalized
							? "match"
							: "substitution",
						cost,
						query,
						source,
						queryTokens,
						sourceTokens,
						i - 1,
						i,
						j - 1,
						j,
						segment.startOffset,
					),
				);
				i--;
				j--;
			} else if (direction === Direction.Insertion) {
				reversed.push(
					operation(
						"insertion",
						options.insertionCost,
						query,
						source,
						queryTokens,
						sourceTokens,
						i - 1,
						i,
						j,
						j,
						segment.startOffset,
					),
				);
				i--;
			} else if (direction === Direction.Deletion) {
				reversed.push(
					operation(
						"deletion",
						options.deletionCost,
						query,
						source,
						queryTokens,
						sourceTokens,
						i,
						i,
						j - 1,
						j,
						segment.startOffset,
					),
				);
				j--;
			} else if (direction === Direction.Split) {
				const lexicalCost = substitutionCost(
					queryTokens[i - 2]!.normalized + queryTokens[i - 1]!.normalized,
					sourceTokens[j - 1]!.normalized,
				);
				reversed.push(
					operation(
						"split",
						splitTransitionCost(lexicalCost, options),
						query,
						source,
						queryTokens,
						sourceTokens,
						i - 2,
						i,
						j - 1,
						j,
						segment.startOffset,
					),
				);
				i -= 2;
				j--;
			} else {
				const lexicalCost = substitutionCost(
					queryTokens[i - 1]!.normalized,
					sourceTokens[j - 2]!.normalized + sourceTokens[j - 1]!.normalized,
				);
				reversed.push(
					operation(
						"merge",
						mergeTransitionCost(lexicalCost, options),
						query,
						source,
						queryTokens,
						sourceTokens,
						i - 1,
						i,
						j - 2,
						j,
						segment.startOffset,
					),
				);
				i--;
				j -= 2;
			}
		}
		if (j >= end) continue;
		const operations = reversed.reverse();
		const startOffset = sourceTokens[j]!.startOffset;
		const endOffset = sourceTokens[end - 1]!.endOffset;
		candidates.push({
			startOffset,
			endOffset,
			matchedText: source.slice(startOffset, endOffset),
			totalCost,
			normalizedCost: totalCost / queryTokens.length,
			queryTokenCount: queryTokens.length,
			sourceTokenCount: end - j,
			exactQueryTokenCount: endpointExactEvidence,
			operations,
			segment,
		});
	}
	return {
		candidates: suppressOverlappingCandidates(candidates),
		omittedBestNormalizedCost,
	};
}

function exactAlignmentsInSegment<TMetadata>(
	query: string,
	source: string,
	queryTokens: readonly AlignmentToken[],
	sourceTokens: readonly AlignmentToken[],
	segment: AlignmentSourceSegment<TMetadata>,
	candidateCapacity: number,
): AlignmentCandidate<TMetadata>[] {
	const candidates: AlignmentCandidate<TMetadata>[] = [];
	const prefixLengths = new Uint32Array(queryTokens.length);
	for (let index = 1, prefixLength = 0; index < queryTokens.length; index++) {
		while (
			prefixLength > 0 &&
			queryTokens[index]!.normalized !== queryTokens[prefixLength]!.normalized
		) {
			prefixLength = prefixLengths[prefixLength - 1]!;
		}
		if (queryTokens[index]!.normalized === queryTokens[prefixLength]!.normalized) {
			prefixLength++;
		}
		prefixLengths[index] = prefixLength;
	}

	for (let index = 0, matched = 0; index < sourceTokens.length; index++) {
		while (
			matched > 0 &&
			sourceTokens[index]!.normalized !== queryTokens[matched]!.normalized
		) {
			matched = prefixLengths[matched - 1]!;
		}
		if (sourceTokens[index]!.normalized === queryTokens[matched]!.normalized) matched++;
		if (matched !== queryTokens.length) continue;

		const start = index - queryTokens.length + 1;
		const operations = queryTokens.map((_, index) =>
			operation(
				"match",
				0,
				query,
				source,
				queryTokens,
				sourceTokens,
				index,
				index + 1,
				start + index,
				start + index + 1,
				segment.startOffset,
			),
		);
		const startOffset = sourceTokens[start]!.startOffset;
		const endOffset = sourceTokens[start + queryTokens.length - 1]!.endOffset;
		candidates.push({
			startOffset,
			endOffset,
			matchedText: source.slice(startOffset, endOffset),
			totalCost: 0,
			normalizedCost: 0,
			queryTokenCount: queryTokens.length,
			sourceTokenCount: queryTokens.length,
			exactQueryTokenCount: queryTokens.length,
			operations,
			segment,
		});
		if (candidates.length >= candidateCapacity) break;
		matched = prefixLengths[matched - 1]!;
	}
	return candidates;
}

function compareCandidates<TMetadata>(
	a: AlignmentCandidate<TMetadata>,
	b: AlignmentCandidate<TMetadata>,
): number {
	return (
		a.normalizedCost - b.normalizedCost ||
		b.exactQueryTokenCount - a.exactQueryTokenCount ||
		b.queryTokenCount - a.queryTokenCount ||
		a.startOffset - b.startOffset ||
		a.endOffset - b.endOffset
	);
}

function operationAnchorKey(operation: AlignmentOperation): string | null {
	if (
		operation.queryEndOffset <= operation.queryStartOffset ||
		operation.sourceEndOffset <= operation.sourceStartOffset
	) {
		return null;
	}
	return (
		`${operation.queryStartOffset}:${operation.queryEndOffset}:` +
		`${operation.sourceStartOffset}:${operation.sourceEndOffset}`
	);
}

/**
 * Decide whether two tracebacks describe the same occurrence. Merely overlapping
 * is insufficient: repeated phrases can have legitimate shifted occurrences.
 * Alternate tracebacks for one occurrence share at least one query-to-source
 * operation anchor, while shifted repetitions map those query tokens elsewhere.
 */
function candidatesDescribeSamePassage<TMetadata>(
	a: AlignmentCandidate<TMetadata>,
	b: AlignmentCandidate<TMetadata>,
): boolean {
	if (a.segment !== b.segment) return false;
	if (a.startOffset === b.startOffset && a.endOffset === b.endOffset) return true;
	if (a.startOffset >= b.endOffset || a.endOffset <= b.startOffset) return false;

	const anchors = new Set(
		a.operations.map(operationAnchorKey).filter((anchor): anchor is string => anchor !== null),
	);
	return b.operations.some((item) => {
		const anchor = operationAnchorKey(item);
		return anchor !== null && anchors.has(anchor);
	});
}

/** Collapse alternate tracebacks over the same passage without crossing segments. */
function suppressOverlappingCandidates<TMetadata>(
	candidates: readonly AlignmentCandidate<TMetadata>[],
): AlignmentCandidate<TMetadata>[] {
	const retained: AlignmentCandidate<TMetadata>[] = [];
	for (const candidate of [...candidates].sort(compareCandidates)) {
		if (!retained.some((existing) => candidatesDescribeSamePassage(existing, candidate))) {
			retained.push(candidate);
		}
	}
	return retained.sort(compareCandidates);
}

/**
 * Fit the complete query into every source segment and return only candidates
 * competitive with the global best alignment. An exact match suppresses fuzzy
 * alternatives but repeated exact occurrences are all retained.
 */
export function findCompetitiveAlignments<TMetadata = unknown>(
	query: string,
	source: string,
	options: AlignmentMatcherOptions<TMetadata> = {},
): AlignmentSearchResult<TMetadata> {
	const resolved = resolveOptions(source, options);
	if (query.length > MAX_QUERY_CHARACTERS || source.length > MAX_SOURCE_CHARACTERS) {
		throw new AlignmentBudgetExceededError();
	}
	const queryTokens = tokenizeForAlignment(query);
	if (queryTokens.length < resolved.minQueryTokens) {
		return {
			queryTokens,
			candidates: [],
			bestNormalizedCost: null,
			competitiveNormalizedCostLimit: null,
			truncated: false,
		};
	}
	if (queryTokens.length > resolved.maxQueryTokens) {
		throw new AlignmentBudgetExceededError();
	}
	const allSourceTokens = sourceTokensExcluding(
		source,
		resolved.ignoredSourceRanges,
		resolved.maxSourceTokens,
	);
	const segmentedTokens = resolved.segments.map((segment) => ({
		segment,
		tokens: tokensInSegment(allSourceTokens, segment),
	}));
	const retainedCapacity = resolved.candidateLimit + 1;
	const exactCandidates: AlignmentCandidate<TMetadata>[] = [];
	for (const { segment, tokens } of segmentedTokens) {
		exactCandidates.push(
			...exactAlignmentsInSegment(
				query,
				source,
				queryTokens,
				tokens,
				segment,
				retainedCapacity - exactCandidates.length,
			),
		);
		if (exactCandidates.length >= retainedCapacity) break;
	}
	if (exactCandidates.length > 0) {
		const truncated = exactCandidates.length > resolved.candidateLimit;
		return {
			queryTokens,
			candidates: exactCandidates.slice(0, resolved.candidateLimit),
			bestNormalizedCost: 0,
			competitiveNormalizedCostLimit: 0,
			truncated,
		};
	}
	const alignmentCells = segmentedTokens.reduce(
		(total, { tokens }) => total + (queryTokens.length + 1) * (tokens.length + 1),
		0,
	);
	if (alignmentCells > resolved.maxAlignmentCells) {
		throw new AlignmentBudgetExceededError();
	}
	const substitutionCost = cachedSubstitutionCost(resolved.substitutionCost);
	let all: AlignmentCandidate<TMetadata>[] = [];
	let omittedBestNormalizedCost: number | null = null;
	for (const { segment, tokens } of segmentedTokens) {
		const segmentResult = alignSegment(
			query,
			source,
			queryTokens,
			tokens,
			segment,
			resolved,
			substitutionCost,
		);
		if (segmentResult.omittedBestNormalizedCost !== null) {
			omittedBestNormalizedCost = Math.min(
				omittedBestNormalizedCost ?? Number.POSITIVE_INFINITY,
				segmentResult.omittedBestNormalizedCost,
			);
		}

		const merged = suppressOverlappingCandidates([...all, ...segmentResult.candidates]);
		if (merged.length > retainedCapacity) {
			for (const omitted of merged.slice(retainedCapacity)) {
				omittedBestNormalizedCost = Math.min(
					omittedBestNormalizedCost ?? Number.POSITIVE_INFINITY,
					omitted.normalizedCost,
				);
			}
			all = merged.slice(0, retainedCapacity);
		} else {
			all = merged;
		}
	}
	if (all.length === 0) {
		return {
			queryTokens,
			candidates: [],
			bestNormalizedCost: null,
			competitiveNormalizedCostLimit: null,
			truncated: false,
		};
	}
	all.sort(compareCandidates);
	const bestNormalizedCost = all[0]!.normalizedCost;
	const competitiveNormalizedCostLimit =
		bestNormalizedCost <= EPSILON
			? 0
			: Math.min(
					resolved.maxNormalizedCost,
					bestNormalizedCost + resolved.competitiveNormalizedCostMargin,
				);
	const competitive = suppressOverlappingCandidates(
		all.filter(
			(candidate) => candidate.normalizedCost <= competitiveNormalizedCostLimit + EPSILON,
		),
	);
	const truncated =
		competitive.length > resolved.candidateLimit ||
		(omittedBestNormalizedCost !== null &&
			omittedBestNormalizedCost <= competitiveNormalizedCostLimit + EPSILON);
	return {
		queryTokens,
		candidates: competitive.slice(0, resolved.candidateLimit),
		bestNormalizedCost,
		competitiveNormalizedCostLimit,
		truncated,
	};
}
