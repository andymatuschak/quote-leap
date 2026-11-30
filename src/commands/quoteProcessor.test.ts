import { describe, expect, it } from "bun:test";
import type { QuoteParagraph, QuoteProcessResult } from "../types";
import type { SourceDocument } from "../sources/types";
import { processQuoteWithSource } from "./quoteProcessor";
import { createEditorChanges, getReplacementText } from "./quoteProcessorUtils";

const quote: QuoteParagraph = {
	rawText: "a dictated quotation",
	startOffset: 10,
	endOffset: 32,
	expandTo: "sentence",
};

describe("quote processor changes", () => {
	it("inserts an unambiguous match", () => {
		const result: QuoteProcessResult = { status: "success", replacement: "> A quotation." };
		expect(getReplacementText(result)).toBe("> A quotation.");
		expect(
			createEditorChanges([quote], [result], (offset) => ({ line: 0, ch: offset })),
		).toEqual([
			{
				from: { line: 0, ch: 10 },
				to: { line: 0, ch: 32 },
				text: "> A quotation.",
			},
		]);
	});

	it("leaves an unmatched directive unchanged", () => {
		const result: QuoteProcessResult = { status: "no-match" };
		expect(getReplacementText(result)).toBeNull();
		expect(createEditorChanges([quote], [result], () => ({ line: 0, ch: 0 }))).toEqual([]);
	});

	it("leaves an over-budget directive unchanged", () => {
		const result: QuoteProcessResult = { status: "too-large" };
		expect(getReplacementText(result)).toBeNull();
		expect(createEditorChanges([quote], [result], () => ({ line: 0, ch: 0 }))).toEqual([]);
	});

	it("leaves an ambiguous directive unchanged", () => {
		const result: QuoteProcessResult = { status: "multiple-matches" };
		expect(getReplacementText(result)).toBeNull();
		expect(createEditorChanges([quote], [result], () => ({ line: 0, ch: 0 }))).toEqual([]);
	});

	it("leaves a directive unchanged when competitive matches were truncated", () => {
		const source: SourceDocument = {
			textContent: "a a a a b a b c c",
			createSourceLink: () => {
				throw new Error("A truncated search must not format a replacement");
			},
		};
		const result = processQuoteWithSource({ ...quote, rawText: "a b a c" }, source, {
			candidateLimit: 2,
		});

		expect(result).toEqual({ status: "multiple-matches" });
		expect(getReplacementText(result)).toBeNull();
	});

	it("rejects an unbounded expanded passage before formatting it", () => {
		const source: SourceDocument = {
			textContent: `unique phrase here ${"word ".repeat(4_000)}`,
			createSourceLink: () => {
				throw new Error("An oversized passage must not be formatted");
			},
		};
		const result = processQuoteWithSource({ ...quote, rawText: "unique phrase here" }, source);

		expect(result).toEqual({ status: "too-large" });
	});

	it("rejects an oversized raw selector even when ignored markers make the display short", () => {
		const ignored = "x".repeat(20_000);
		const textContent = `The quick brown ${ignored} fox jumps.`;
		const markerStart = textContent.indexOf(ignored);
		const source: SourceDocument = {
			textContent,
			semanticRanges: [
				{
					startOffset: markerStart,
					endOffset: markerStart + ignored.length,
					contentKind: "ancillary",
					ignoreForMatching: true,
				},
			],
			createSourceLink: () => {
				throw new Error("An oversized selector must not be formatted");
			},
		};

		expect(
			processQuoteWithSource({ ...quote, rawText: "The quick brown fox jumps" }, source),
		).toEqual({ status: "too-large" });
	});
});
