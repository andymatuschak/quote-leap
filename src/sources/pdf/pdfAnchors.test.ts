import { describe, expect, it } from "bun:test";
import {
	createPdfAnchorIndex,
	legacyPdfSelectionRanges,
	mapPdfTextRange,
	resolvePdfSelector,
} from "./pdfAnchors";
import type { ParsedPdf } from "./pdfParser";
import type { PdfTextSpan } from "./pdfText";

function span(
	start: number,
	end: number,
	itemIndex = 0,
	pageNumber = 1,
	sourceStart = 0,
): PdfTextSpan {
	return { start, end, itemIndex, pageNumber, sourceStart, sourceEnd: sourceStart + end - start };
}
function parsed(text: string, spans = [span(0, text.length)]): ParsedPdf {
	return { text, spans };
}

describe("PDF text anchors", () => {
	it("projects an exact quotation across pages without selecting intervening content", () => {
		const index = createPdfAnchorIndex(
			parsed("First page. Second page.", [span(0, 11, 4), span(12, 24, 1, 2)]),
		);
		const result = resolvePdfSelector(index, { exact: "page. Second" });
		expect(result).toMatchObject({
			status: "resolved",
			ranges: [
				{ pageNumber: 1, itemIndex: 4, startOffset: 6, endOffset: 11 },
				{ pageNumber: 2, itemIndex: 1, startOffset: 0, endOffset: 6 },
			],
		});
	});
	it("keeps row-major column fragments separate in reconstructed reading order", () => {
		const book = parsed("Left start left end. Right start right end.", [
			span(0, 10, 0),
			span(11, 20, 2),
			span(21, 32, 1),
			span(33, 43, 3),
		]);
		const result = resolvePdfSelector(createPdfAnchorIndex(book), {
			exact: "Left start left end.",
		});
		expect(result.status).toBe("resolved");
		if (result.status === "resolved")
			expect(result.ranges.map((range) => range.itemIndex)).toEqual([0, 2]);
	});
	it("maps typography and collapsed whitespace to the original cleaned offsets", () => {
		const text = "Before. The reader’s\n\nquiet choice—today. After.";
		const result = resolvePdfSelector(createPdfAnchorIndex(parsed(text)), {
			exact: "The reader's quiet choice-today.",
		});
		expect(result).toMatchObject({
			status: "resolved",
			start: 8,
			end: text.indexOf(" After."),
			errors: 0,
		});
	});
	it("uses the existing bounded fuzzy matcher only after exact matching fails", () => {
		const result = resolvePdfSelector(
			createPdfAnchorIndex(parsed("The quick brown fox jumps.")),
			{ exact: "The quik brown fox jumps." },
		);
		expect(result).toMatchObject({ status: "resolved", errors: 1 });
	});
	it("anchors Unicode passages without an English word-count requirement", () => {
		const text = "前書き。静かな読書 📚 続く。";
		const exact = "静かな読書 📚";
		expect(resolvePdfSelector(createPdfAnchorIndex(parsed(text)), { exact })).toMatchObject({
			status: "resolved",
			start: text.indexOf(exact),
			end: text.indexOf(exact) + exact.length,
			errors: 0,
		});
	});
	it("retains ambiguity with the first occurrence available for click navigation", () => {
		const index = createPdfAnchorIndex(parsed("The quick brown fox. The quick brown fox."));
		expect(resolvePdfSelector(index, { exact: "The quick brown fox." })).toEqual({
			status: "ambiguous",
			firstMatch: {
				start: 0,
				end: 20,
				errors: 0,
				ranges: [{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 20 }],
			},
		});
	});
	it("maps only the first repeated passage, including its cross-page fragments", () => {
		const text = "First page. Second page. First page. Second page.";
		const index = createPdfAnchorIndex(
			parsed(text, [span(0, 11, 4, 2), span(12, 23, 1, 3), span(24, 47, 8, 9)]),
		);
		expect(resolvePdfSelector(index, { exact: "page. Second" })).toEqual({
			status: "ambiguous",
			firstMatch: {
				start: 6,
				end: 18,
				errors: 0,
				ranges: [
					{ pageNumber: 2, itemIndex: 4, startOffset: 6, endOffset: 11 },
					{ pageNumber: 3, itemIndex: 1, startOffset: 0, endOffset: 6 },
				],
			},
		});
	});
	it("retains the first tied fuzzy occurrence rather than merging its endpoint variants", () => {
		const index = createPdfAnchorIndex(parsed("hello world hello world"));
		expect(resolvePdfSelector(index, { exact: "hello worlds" })).toMatchObject({
			status: "ambiguous",
			firstMatch: {
				start: 0,
				end: 11,
				errors: 1,
				ranges: [{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 11 }],
			},
		});
	});
	it("uses surrounding context to distinguish repeated text", () => {
		const text = "First: a careful reader waits. Second: a careful reader waits.";
		const result = resolvePdfSelector(createPdfAnchorIndex(parsed(text)), {
			exact: "a careful reader waits.",
			prefix: "Second: ",
		});
		expect(result).toMatchObject({ status: "resolved", start: text.lastIndexOf("a careful") });
	});
	it("reports no match without painting a page fallback", () => {
		expect(
			resolvePdfSelector(createPdfAnchorIndex(parsed("A quiet morning.")), {
				exact: "Nothing remotely similar to this document.",
			}),
		).toEqual({ status: "missing" });
	});
	it("bounds excessive repeated candidates", () => {
		const text = "same ".repeat(10_001);
		expect(resolvePdfSelector(createPdfAnchorIndex(parsed(text)), { exact: "same" })).toEqual({
			status: "limited",
		});
	});
	it("reports over-budget fuzzy searches but preserves the cheap exact path", () => {
		const quotation = "An unusually long passage. ".repeat(600);
		const index = createPdfAnchorIndex(parsed("x".repeat(1_500_000) + quotation));
		expect(resolvePdfSelector(index, { exact: quotation })).toMatchObject({
			status: "resolved",
			errors: 0,
		});
		expect(
			resolvePdfSelector(index, { exact: "Completely changed text. ".repeat(600) }),
		).toEqual({ status: "limited" });
	});
	it("maps a ligature fragment to the entire original glyph", () => {
		const book = parsed("office", [
			span(0, 2),
			{ ...span(2, 4), sourceStart: 2, sourceEnd: 3 },
			span(4, 6, 0, 1, 3),
		]);
		expect(mapPdfTextRange(book, 3, 4)).toEqual([
			{ pageNumber: 1, itemIndex: 0, startOffset: 2, endOffset: 3 },
		]);
		expect(mapPdfTextRange(book, 0, 6)).toEqual([
			{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 },
		]);
	});
	it("does not bridge omitted glyphs inside an original item", () => {
		const book = parsed("abcd", [span(0, 2), span(2, 4, 0, 1, 3)]);
		expect(mapPdfTextRange(book, 0, 4)).toEqual([
			{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 2 },
			{ pageNumber: 1, itemIndex: 0, startOffset: 3, endOffset: 5 },
		]);
	});
	it("does not bridge removed running matter between native items", () => {
		const book = parsed("First last", [span(0, 5, 0), span(6, 10, 2)]);
		expect(mapPdfTextRange(book, 0, 10).map((range) => range.itemIndex)).toEqual([0, 2]);
	});
	it.each([
		[-1, 3],
		[1, 1],
		[2, 1],
		[0, 100],
		[0.5, 3],
		[0, Number.NaN],
	])("rejects invalid cleaned bounds %s..%s", (start, end) => {
		expect(mapPdfTextRange(parsed("text"), start, end)).toEqual([]);
	});
	it("maps old positional links with clipping to original item offsets", () => {
		const book = parsed("first last", [span(0, 5, 2, 3), span(6, 10, 4, 3)]);
		expect(legacyPdfSelectionRanges(book, 3, [2, 2, 4, 3])).toEqual([
			{ pageNumber: 3, itemIndex: 2, startOffset: 2, endOffset: 5 },
			{ pageNumber: 3, itemIndex: 4, startOffset: 0, endOffset: 3 },
		]);
		expect(legacyPdfSelectionRanges(book, 1, [2, 2, 4, 3])).toEqual([]);
		expect(legacyPdfSelectionRanges(book, 3, [4, 3, 2, 2])).toEqual([]);
	});
});
