import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import { createPdfSourceFromParsed } from "./pdfSource";
import type { PdfTextSpan } from "./pdfText";
import { parsePdfLink } from "../../utils/pdfLinkParser";

function span(start: number, end: number, itemIndex: number, pageNumber = 1): PdfTextSpan {
	return { start, end, itemIndex, pageNumber, sourceStart: 0, sourceEnd: end - start };
}

describe("PDF citation mapping", () => {
	it("stores exact matched source text and context with safe path encoding", () => {
		const source = createPdfSourceFromParsed(
			"Books/a # (b).pdf",
			{
				text: "Original text.",
				spans: [span(0, 14, 2, 3)],
			},
			"vault",
		);
		expect(source.createSourceLink(2, 12)).toBe(
			"[↗](<Books/a%20%23%20%28b%29.pdf#page=3&selector%28type=TextQuoteSelector,exact=iginal%20tex,prefix=Or,suffix=t.%29>)",
		);
	});
	it("maps expanded ligatures back to the whole original glyph", () => {
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{
				text: "fi",
				spans: [{ ...span(0, 2, 4), sourceStart: 8, sourceEnd: 9 }],
			},
			"vault",
		);
		expect(source.createSourceLink(0, 2)).toContain("exact=fi");
		expect(source.createSourceLink(0, 2)).not.toContain("selection=");
	});
	it("uses the first page for a cross-page quotation", () => {
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{
				text: "First last",
				spans: [span(0, 5, 1), span(6, 10, 1, 2)],
			},
			"vault",
		);
		expect(source.createSourceLink(0, 10)).toBe(
			"[↗](<book.pdf#page=1&selector%28type=TextQuoteSelector,exact=First%20last%29>)",
		);
	});
	it("does not highlight other columns interleaved in the native text layer", () => {
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{
				text: "Left column. Right column.",
				spans: [span(0, 5, 0), span(5, 12, 2), span(13, 19, 1), span(19, 26, 3)],
			},
			"vault",
		);
		expect(source.createSourceLink(0, 12)).toContain(
			"selector%28type=TextQuoteSelector,exact=Left%20column.",
		);
		expect(source.createSourceLink(0, 12)).not.toContain("selection=");
	});
	it("does not invent native selection support for external viewers", () => {
		const url = new URL("./fixtures/a.pdf", import.meta.url);
		const source = createPdfSourceFromParsed(
			fileURLToPath(url),
			{
				text: "Text",
				spans: [span(0, 4, 0, 2)],
			},
			"external",
		);
		expect(source.createSourceLink(0, 4)).toBe(
			`[↗](<${url.href}#page=2&selector%28type=TextQuoteSelector,exact=Text%29>)`,
		);
	});
	it("creates a text selector across gaps in the original PDF item sequence", () => {
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{
				text: "First last",
				spans: [span(0, 5, 0), span(6, 10, 2)],
			},
			"vault",
		);
		expect(source.createSourceLink(0, 10)).toContain("exact=First%20last");
		expect(source.createSourceLink(0, 10)).not.toContain("selection=");
	});
	it("keeps context bounded and independent of the displayed blockquote", () => {
		const text = "A".repeat(200) + "Matched source words." + "Z".repeat(200);
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{ text, spans: [span(0, text.length, 0)] },
			"vault",
		);
		const link = source.createSourceLink(200, 221);
		const parsed = parsePdfLink(link.slice(6, -2));
		expect(parsed?.selector?.exact).toBe("Matched source words.");
		expect(parsed?.selector?.prefix).toBe("A".repeat(64));
		expect(parsed?.selector?.suffix).toBe("Z".repeat(64));
	});
	it("rejects a range with no mapped text", () => {
		const source = createPdfSourceFromParsed("book.pdf", { text: "", spans: [] }, "vault");
		expect(() => source.createSourceLink(0, 1)).toThrow("Cannot locate");
	});
	it("does not generate a citation that the reader would reject for length", () => {
		const text = "x".repeat(16_385);
		const source = createPdfSourceFromParsed(
			"book.pdf",
			{ text, spans: [span(0, text.length, 0)] },
			"vault",
		);
		expect(() => source.createSourceLink(0, text.length)).toThrow("too long");
	});
});
