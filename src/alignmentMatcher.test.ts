import { describe, expect, it } from "bun:test";
import {
	AlignmentBudgetExceededError,
	findCompetitiveAlignments,
	tokenizeForAlignment,
} from "./alignmentMatcher";

describe("tokenizeForAlignment", () => {
	it("normalizes Unicode typography without losing original offsets", () => {
		const text = "“CAFÉ” can’t co\u00adoperate — 東京 ２";
		const tokens = tokenizeForAlignment(text);

		expect(tokens.map((token) => token.normalized)).toEqual([
			"café",
			"cant",
			"cooperate",
			"東京",
			"2",
		]);
		for (const token of tokens) {
			expect(text.slice(token.startOffset, token.endOffset)).toBe(token.text);
		}
	});
});

describe("findCompetitiveAlignments", () => {
	it("returns exact matches at original source offsets", () => {
		const source = "Before — The QUICK, brown fox jumps. After.";
		const result = findCompetitiveAlignments("the quick brown fox", source);

		expect(result.candidates).toHaveLength(1);
		const candidate = result.candidates[0]!;
		expect(candidate.matchedText).toBe("The QUICK, brown fox");
		expect(source.slice(candidate.startOffset, candidate.endOffset)).toBe(
			candidate.matchedText,
		);
		expect(candidate.totalCost).toBe(0);
		expect(candidate.operations.map((operation) => operation.type)).toEqual([
			"match",
			"match",
			"match",
			"match",
		]);
	});

	it("fits a query insertion while consuming the full query", () => {
		const source = "We build small tools for thought today.";
		const result = findCompetitiveAlignments("build very small tools for thought", source);
		const candidate = result.candidates[0]!;

		expect(candidate.matchedText).toBe("build small tools for thought");
		expect(candidate.totalCost).toBe(1);
		expect(
			candidate.operations.find((operation) => operation.type === "insertion")?.queryText,
		).toBe("very");
	});

	it("fits a source word deleted from the query", () => {
		const source = "We build remarkably small tools for thought today.";
		const result = findCompetitiveAlignments("build small tools for thought", source);
		const candidate = result.candidates[0]!;

		expect(candidate.matchedText).toBe("build remarkably small tools for thought");
		expect(candidate.totalCost).toBe(1);
		expect(
			candidate.operations.find((operation) => operation.type === "deletion")?.sourceText,
		).toBe("remarkably");
	});

	it("records whole-word substitutions", () => {
		const source = "We build small tools for thought today.";
		const result = findCompetitiveAlignments("build tiny tools for thought", source);
		const candidate = result.candidates[0]!;
		const substitution = candidate.operations.find(
			(operation) => operation.type === "substitution",
		);

		expect(candidate.matchedText).toBe("build small tools for thought");
		expect(candidate.totalCost).toBe(1);
		expect(substitution?.queryText).toBe("tiny");
		expect(substitution?.sourceText).toBe("small");
	});

	it("charges a fractional substitution cost for a spelling error", () => {
		const source = "The quick brown fox jumps.";
		const result = findCompetitiveAlignments("the quik brown fox", source);
		const candidate = result.candidates[0]!;

		expect(candidate.totalCost).toBeGreaterThan(0);
		expect(candidate.totalCost).toBeLessThan(1);
		expect(
			candidate.operations.find((operation) => operation.type === "substitution")?.sourceText,
		).toBe("quick");
	});

	it("aligns a query-side token split", () => {
		const source = "A sunflower turns toward the morning light.";
		const result = findCompetitiveAlignments(
			"sun flower turns toward the morning light",
			source,
		);
		const candidate = result.candidates[0]!;

		expect(candidate.matchedText).toBe("sunflower turns toward the morning light");
		expect(
			candidate.operations.find((operation) => operation.type === "split")?.queryText,
		).toBe("sun flower");
		expect(
			candidate.operations.find((operation) => operation.type === "split")?.sourceText,
		).toBe("sunflower");
	});

	it("aligns a query-side token merge", () => {
		const source = "The sun flower turns toward morning light.";
		const result = findCompetitiveAlignments("sunflower turns toward morning light", source);
		const candidate = result.candidates[0]!;

		expect(candidate.matchedText).toBe("sun flower turns toward morning light");
		expect(
			candidate.operations.find((operation) => operation.type === "merge")?.queryText,
		).toBe("sunflower");
		expect(
			candidate.operations.find((operation) => operation.type === "merge")?.sourceText,
		).toBe("sun flower");
	});

	it("uses the entire query instead of accepting a shared prefix", () => {
		const source =
			"No matter how much rain falls, we leave. Later, no matter how much you want tea today, wait.";
		const result = findCompetitiveAlignments("no matter how much you want tea today", source);

		expect(result.candidates).toHaveLength(1);
		expect(result.candidates[0]!.matchedText).toBe("no matter how much you want tea today");
	});

	it("retains repeated exact matches but suppresses fuzzy alternatives", () => {
		const source =
			"Bright birds cross here. Bright birds cross there. Bright birds crossed elsewhere.";
		const result = findCompetitiveAlignments("bright birds cross", source);

		expect(result.candidates.map((candidate) => candidate.matchedText)).toEqual([
			"Bright birds cross",
			"Bright birds cross",
		]);
		expect(result.bestNormalizedCost).toBe(0);
		expect(result.competitiveNormalizedCostLimit).toBe(0);
	});

	it("retains shifted exact occurrences that overlap", () => {
		const result = findCompetitiveAlignments("go go", "go go go", {
			minQueryTokens: 2,
		});

		expect(
			result.candidates.map(({ startOffset, endOffset }) => [startOffset, endOffset]),
		).toEqual([
			[0, 5],
			[3, 8],
		]);
	});

	it("retains shifted fuzzy occurrences that overlap", () => {
		const result = findCompetitiveAlignments("go go", "go goo go", {
			minQueryTokens: 2,
			competitiveNormalizedCostMargin: 0,
		});

		expect(
			result.candidates.map(({ startOffset, endOffset }) => [startOffset, endOffset]),
		).toEqual([
			[0, 6],
			[3, 9],
		]);
	});

	it("preserves segment metadata and never aligns across segment boundaries", () => {
		const source = "alpha beta gamma delta | alpha beta gamma delta";
		const divider = source.indexOf("|");
		const result = findCompetitiveAlignments("alpha beta gamma delta", source, {
			segments: [
				{
					startOffset: 0,
					endOffset: divider,
					id: "body",
					metadata: { region: "bodymatter" },
				},
				{
					startOffset: divider + 1,
					endOffset: source.length,
					id: "notes",
					metadata: { region: "backmatter" },
				},
			],
		});

		expect(result.candidates).toHaveLength(2);
		expect(result.candidates.map((candidate) => candidate.segment?.metadata?.region)).toEqual([
			"bodymatter",
			"backmatter",
		]);
		const crossing = findCompetitiveAlignments("beta gamma delta", source, {
			maxNormalizedCost: 0,
			segments: [
				{ startOffset: 0, endOffset: source.indexOf("gamma") },
				{ startOffset: source.indexOf("gamma"), endOffset: divider },
			],
		});
		expect(crossing.candidates).toHaveLength(0);
	});

	it("ignores marked source ranges without corrupting original offsets", () => {
		const source = "Keep use17 only this phrase.";
		const markerStart = source.indexOf("17");
		const result = findCompetitiveAlignments("use only this phrase", source, {
			ignoredSourceRanges: [{ startOffset: markerStart, endOffset: markerStart + 2 }],
		});

		expect(result.candidates).toHaveLength(1);
		expect(result.candidates[0]!.totalCost).toBe(0);
		expect(result.candidates[0]!.matchedText).toBe("use17 only this phrase");
		expect(
			source.slice(result.candidates[0]!.startOffset, result.candidates[0]!.endOffset),
		).toBe(result.candidates[0]!.matchedText);
	});

	it("collapses overlapping fuzzy tracebacks to the best passage", () => {
		const source = "We use only one simple thing in this example.";
		const result = findCompetitiveAlignments("us eonly one simple thing", source);

		expect(result.candidates).toHaveLength(1);
		expect(result.candidates[0]!.matchedText).toContain("use only one simple thing");
	});

	it("reports truncation rather than silently implying uniqueness", () => {
		const source = "one two three; one two three; one two three";
		const result = findCompetitiveAlignments("one two three", source, { candidateLimit: 2 });

		expect(result.candidates).toHaveLength(2);
		expect(result.truncated).toBe(true);
	});

	it("bounds exact candidate construction in repetitive sources", () => {
		const source = `${"one two three ".repeat(5_000)}end`;
		const result = findCompetitiveAlignments("one two three", source, { candidateLimit: 2 });

		expect(result.candidates).toHaveLength(2);
		expect(result.truncated).toBe(true);
	});

	it("bounds fuzzy tracebacks in repetitive sources", () => {
		const source = `${"one two three ".repeat(5_000)}end`;
		const result = findCompetitiveAlignments("one two tree", source, {
			candidateLimit: 2,
			maxAlignmentCells: 100_000,
		});

		expect(result.candidates).toHaveLength(2);
		expect(result.truncated).toBe(true);
	});

	it("retains a better fuzzy candidate from a later segment", () => {
		const source = "one two basket | one two targat";
		const divider = source.indexOf("|");
		const result = findCompetitiveAlignments("one two target", source, {
			candidateLimit: 1,
			segments: [
				{ startOffset: 0, endOffset: divider },
				{ startOffset: divider + 1, endOffset: source.length },
			],
		});

		expect(result.candidates[0]?.matchedText).toBe("one two targat");
	});

	it("bounds fuzzy matrix allocation without blocking exact matches", () => {
		const source = "one two three four five six";
		expect(
			findCompetitiveAlignments("one two three", source, { maxAlignmentCells: 1 }).candidates,
		).toHaveLength(1);
		expect(() =>
			findCompetitiveAlignments("one two tree", source, { maxAlignmentCells: 1 }),
		).toThrow(AlignmentBudgetExceededError);
	});

	it("applies the query-token limit before exact matching", () => {
		const query = "one two three four";
		expect(() => findCompetitiveAlignments(query, query, { maxQueryTokens: 3 })).toThrow(
			AlignmentBudgetExceededError,
		);
	});

	it("applies the fuzzy work budget across all source segments", () => {
		const source = "one two x | one two y";
		const divider = source.indexOf("|");

		expect(() =>
			findCompetitiveAlignments("one two z", source, {
				maxAlignmentCells: 20,
				segments: [
					{ startOffset: 0, endOffset: divider },
					{ startOffset: divider + 1, endOffset: source.length },
				],
			}),
		).toThrow(AlignmentBudgetExceededError);
	});

	it("bounds source tokens before exact matching", () => {
		const source = "one two three";
		expect(() =>
			findCompetitiveAlignments("one two three", source, {
				maxSourceTokens: 2,
			}),
		).toThrow(AlignmentBudgetExceededError);
		expect(
			findCompetitiveAlignments("one two three", source, { maxSourceTokens: 3 }).candidates,
		).toHaveLength(1);
	});

	it("rejects pathological token lengths", () => {
		const longToken = "a".repeat(257);
		expect(() =>
			findCompetitiveAlignments(`${longToken} two three`, `${longToken} two three`),
		).toThrow(AlignmentBudgetExceededError);
	});

	it("preserves fuzzy costs after the bounded substitution cache turns over", () => {
		const filler = Array.from({ length: 10_100 }, (_, index) => `zz${index}`).join(" ");
		const source = `${filler} alhpa betta gamma`;
		const result = findCompetitiveAlignments("alpha beta gamma", source, {
			maxAlignmentCells: 50_000,
		});

		expect(result.candidates.at(-1)?.matchedText).toBe("alhpa betta gamma");
	});

	it("rejects unordered or overlapping source segments", () => {
		expect(() =>
			findCompetitiveAlignments("one two three", "one two three four", {
				segments: [
					{ startOffset: 4, endOffset: 12 },
					{ startOffset: 0, endOffset: 7 },
				],
			}),
		).toThrow("ordered and non-overlapping");
	});
});
