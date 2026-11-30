import { describe, expect, it } from "bun:test";
import { findMatches, MatchCandidatesTruncatedError } from "./fuzzyMatcher";

describe("findMatches", () => {
	it("matches normalized and misspelled text, but requires the complete query", () => {
		const source = "The quick—brown fox jumps over the lazy dog.";
		expect(findMatches("QUICK brown fox", source)).toHaveLength(1);
		expect(findMatches("quik brown foks", source)).toHaveLength(1);
		expect(findMatches("quick brown fox plus unrelated contradictory words", source)).toEqual(
			[],
		);
	});

	it("rejects empty, short, and implausible queries", () => {
		const source = "The quick brown fox jumps over the lazy dog.";
		expect(findMatches("", source)).toEqual([]);
		expect(findMatches("quick brown", source)).toEqual([]);
		expect(findMatches("quick brown", source, { minWords: 2 })).toHaveLength(1);
		expect(findMatches("nothing resembles this query", source)).toEqual([]);
	});

	it("honors confidence and ambiguity configuration", () => {
		const source = "A quik brown fox appears. Later a quik brwn fox appears.";
		expect(findMatches("quick brown fox", source, { scoreThreshold: 1 })).toEqual([]);
		expect(
			findMatches("quick brown fox", source, {
				scoreThreshold: 0.5,
				ambiguityScoreMargin: 0,
			}),
		).toHaveLength(1);
		expect(
			findMatches("quick brown fox", source, {
				scoreThreshold: 0.5,
				ambiguityScoreMargin: 0.2,
			}),
		).toHaveLength(2);
	});

	it("expands a match to its complete sentence", () => {
		const source = "First sentence. The quick brown fox jumps. Last sentence.";
		const match = findMatches("quick brown fox", source)[0];

		expect(match).toEqual({
			passageText: "The quick brown fox jumps.",
			passageStart: source.indexOf("The quick"),
			passageEnd: source.indexOf(" Last"),
		});
	});

	it("handles abbreviations, closing punctuation, and ordinary words ending in a period", () => {
		const title = "I spoke to Dr. Smith yesterday about work.";
		expect(findMatches("Smith yesterday about", title)[0]?.passageText).toBe(title);
		expect(
			findMatches("Hello brave world", "He said, “Hello brave world.” Then left.")[0]
				?.passageText,
		).toBe("He said, “Hello brave world.”");
		expect(
			findMatches(
				"considered answer is",
				"The considered answer is no. Next sentence here.",
			)[0]?.passageText,
		).toBe("The considered answer is no.");
	});

	it("recognizes dotted abbreviations without treating every period as a sentence boundary", () => {
		const source = "We discussed U.S. foreign policy yesterday. Another sentence follows.";
		expect(findMatches("foreign policy yesterday", source)[0]?.passageText).toBe(
			"We discussed U.S. foreign policy yesterday.",
		);
	});

	it("expands a late exact match in a long paragraph without rescanning its prefix per period", () => {
		const source = "ordinary. ".repeat(10_000) + "Unique target quotation.";
		const start = performance.now();
		expect(findMatches("Unique target quotation", source)[0]?.passageText).toBe(
			"Unique target quotation.",
		);
		// The old quadratic prefix search takes several seconds for only 100 KB;
		// linear tokenization/expansion is normally well below 100 ms. Leave ample
		// headroom for a loaded CI runner while guarding that regression.
		expect(performance.now() - start).toBeLessThan(2_000);
	});

	it("expands to paragraph boundaries, including CRLF paragraphs", () => {
		const source =
			"First paragraph.\r\n\r\nThe quick brown fox jumps. It rests.\r\n\r\nLast paragraph.";
		expect(findMatches("quick brown fox", source)[0]?.passageText).toBe(
			"The quick brown fox jumps.",
		);
		expect(
			findMatches("quick brown fox", source, { expandTo: "paragraph" })[0]?.passageText,
		).toBe("The quick brown fox jumps. It rests.");
	});

	it("returns every competitive occurrence with citation offsets", () => {
		const phrase = "same exact quoted phrase";
		const source = `${phrase}.\n\n${phrase}.`;
		const matches = findMatches(phrase, source);

		expect(matches).toHaveLength(2);
		expect(matches.map(({ passageText }) => passageText)).toEqual([`${phrase}.`, `${phrase}.`]);
		expect(matches.map(({ passageStart }) => passageStart)).toEqual([
			0,
			source.lastIndexOf(phrase),
		]);
	});

	it("returns one citation when repeated hits expand to the same passage", () => {
		const sentence = "We can do things, and we can do things.";
		expect(findMatches("we can do things", sentence)).toEqual([
			{ passageText: sentence, passageStart: 0, passageEnd: sentence.length },
		]);
		const paragraph = "We can do things. We can do things.";
		expect(findMatches("we can do things", paragraph)).toHaveLength(2);
		expect(findMatches("we can do things", paragraph, { expandTo: "paragraph" })).toEqual([
			{ passageText: paragraph, passageStart: 0, passageEnd: paragraph.length },
		]);
	});

	it("never expands beyond a source segment", () => {
		const source = "Earlier sentence. Target words live here. Later sentence.";
		const start = source.indexOf("Target");
		const end = source.indexOf(" Later");
		const match = findMatches(
			"Target words live",
			source,
			{},
			{ segments: [{ startOffset: start, endOffset: end, contentKind: "main" }] },
		)[0];

		expect(match).toEqual({
			passageText: "Target words live here.",
			passageStart: start,
			passageEnd: end,
		});
	});

	it("prefers a sole main-body match over explicit ancillary duplicates", () => {
		const phrase = "try to generate a dialogue between the parts";
		const source = `${phrase}.\n\nNotes: ${phrase}.`;
		const divider = source.indexOf("\n\n");
		const context = {
			segments: [
				{ startOffset: 0, endOffset: divider, contentKind: "main" as const },
				{
					startOffset: divider + 2,
					endOffset: source.length,
					contentKind: "ancillary" as const,
				},
			],
		};

		expect(findMatches("generate a dialogue between", source, {}, context)).toHaveLength(1);
		expect(
			findMatches(
				"generate a dialogue between",
				source,
				{ preferMainBodyWhenAmbiguous: false },
				context,
			),
		).toHaveLength(2);
	});

	it("keeps ambiguity when a competing section is structurally unknown", () => {
		const phrase = "same exact quoted phrase";
		const source = `${phrase} | ${phrase}`;
		const divider = source.indexOf("|");
		const matches = findMatches(
			phrase,
			source,
			{},
			{
				segments: [
					{ startOffset: 0, endOffset: divider, contentKind: "main" },
					{ startOffset: divider + 1, endOffset: source.length, contentKind: "unknown" },
				],
			},
		);

		expect(matches).toHaveLength(2);
	});

	it("accepts an ancillary passage when it is the only match", () => {
		const source = "A citation appears only in these end notes.";
		expect(
			findMatches(
				"citation appears only in these",
				source,
				{},
				{
					segments: [
						{ startOffset: 0, endOffset: source.length, contentKind: "ancillary" },
					],
				},
			),
		).toHaveLength(1);
	});

	it("omits ignored note markers while preserving raw citation offsets", () => {
		const source = "Agency is3 about seeing new options.";
		const marker = source.indexOf("3");
		const match = findMatches(
			"agency is about seeing new options",
			source,
			{},
			{
				semanticRanges: [
					{
						startOffset: marker,
						endOffset: marker + 1,
						contentKind: "ancillary",
						ignoreForMatching: true,
					},
				],
			},
		)[0];

		expect(match?.passageText).toBe("Agency is about seeing new options.");
		expect(source.slice(match?.passageStart, match?.passageEnd)).toBe(source);
	});

	it("recognizes a sentence boundary before an ignored note marker", () => {
		const source = "First cited sentence.1 Next sentence here.";
		const marker = source.indexOf("1");
		const context = {
			semanticRanges: [
				{
					startOffset: marker,
					endOffset: marker + 1,
					contentKind: "ancillary" as const,
					ignoreForMatching: true,
				},
			],
		};

		expect(findMatches("First cited sentence", source, {}, context)[0]?.passageText).toBe(
			"First cited sentence.",
		);
		expect(findMatches("Next sentence here", source, {}, context)[0]?.passageText).toBe(
			"Next sentence here.",
		);
	});

	it("reports candidate truncation instead of implying uniqueness", () => {
		const phrase = "same exact quoted phrase";
		expect(() => findMatches(phrase, `${phrase}\n\n${phrase}`, { candidateLimit: 1 })).toThrow(
			MatchCandidatesTruncatedError,
		);
		expect(() => findMatches("a b a c", "a a a a b a b c c", { candidateLimit: 2 })).toThrow(
			MatchCandidatesTruncatedError,
		);
	});
});
