import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { findMatches } from "../../fuzzyMatcher";
import { formatBlockQuoteWithSource } from "../../utils/blockQuoteFormatter";
import { createPdfFixture, type PdfFixturePage } from "./pdfFixture";
import { parsePdf, type ParsedPdf, type PdfJsRuntime } from "./pdfParser";
import { createPdfSourceFromParsed } from "./pdfSource";
import { createPdfAnchorIndex, resolvePdfSelector } from "./pdfAnchors";
import { parsePdfLink } from "../../utils/pdfLinkParser";

// A real, pinned PDF.js engine, used only by tests. Production loads Obsidian's
// matching engine and worker through its public loadPdfJs API.
const runtime: PdfJsRuntime = pdfjs;

const wrappedPage: PdfFixturePage = {
	text: [
		{ text: "The electro-", x: 40, y: 700 },
		{ text: "magnetic signal travels", x: 40, y: 686 },
		{ text: "through a well-lit room.", x: 40, y: 672 },
		{ text: "Another paragraph begins here.", x: 40, y: 630 },
		{ text: "It has its own conclusion.", x: 40, y: 616 },
	],
};

async function rawPageText(data: ArrayBuffer, pageNumber = 1): Promise<string[]> {
	const task = pdfjs.getDocument({
		data: new Uint8Array(data.slice(0)),
		isEvalSupported: false,
		disableFontFace: true,
		useSystemFonts: false,
		verbosity: 0,
	});
	try {
		const document = await task.promise;
		const page = await document.getPage(pageNumber);
		const content = await page.getTextContent({ disableNormalization: true });
		return content.items.flatMap((item) => ("str" in item ? [item.str] : []));
	} finally {
		await task.destroy();
	}
}

function selectedRawText(link: string, items: readonly string[], parsed: ParsedPdf): string {
	const citation = parsePdfLink(link.match(/<(.+)>/)?.[1] ?? "");
	if (!citation?.selector) throw new Error("Expected PDF text selector");
	const result = resolvePdfSelector(createPdfAnchorIndex(parsed), citation.selector);
	if (result.status !== "resolved") throw new Error(`PDF selector ${result.status}`);
	return result.ranges
		.map((range) => items[range.itemIndex]!.slice(range.startOffset, range.endOffset))
		.join("");
}

describe("real PDF extraction and citation integration", () => {
	test("repairs physical wraps and line-end hyphens while preserving paragraphs", async () => {
		const parsed = await parsePdf(createPdfFixture([wrappedPage]), runtime);
		expect(parsed.text).toBe(
			"The electromagnetic signal travels through a well-lit room.\n\n" +
				"Another paragraph begins here. It has its own conclusion.",
		);
	});

	test("separates independently positioned word fragments without splitting words", async () => {
		const data = createPdfFixture([
			{
				text: [
					{ text: "Separate", x: 40, y: 700 },
					{ text: "fragments", x: 110, y: 700 },
					{ text: "remain readable.", x: 186, y: 700 },
				],
			},
		]);
		expect((await parsePdf(data, runtime)).text).toBe("Separate fragments remain readable.");
	});

	test("preserves a common compound word even when its hyphen falls at a wrap", async () => {
		const data = createPdfFixture([
			{
				text: [
					{ text: "The self-", x: 40, y: 700 },
					{ text: "directed learner keeps notes.", x: 40, y: 686 },
				],
			},
		]);
		expect((await parsePdf(data, runtime)).text).toBe("The self-directed learner keeps notes.");
	});

	test("produces a clean blockquote through the actual matcher and formatter", async () => {
		const parsed = await parsePdf(createPdfFixture([wrappedPage]), runtime);
		const source = createPdfSourceFromParsed("Sources/Original fixture.pdf", parsed, "vault");
		const matches = findMatches(
			"the electromagnetic signal travels through a well lit room",
			source.textContent,
			{},
			source,
		);
		expect(matches).toHaveLength(1);
		const match = matches[0];
		if (!match) throw new Error("Expected quote match");
		const quote = formatBlockQuoteWithSource(match, source);
		expect(quote).toMatch(
			/^> The electromagnetic signal travels through a well-lit room\. \[↗\]\(<Sources\/Original%20fixture\.pdf#page=1&selector%28.+%29>\)$/,
		);
		expect(quote).not.toContain("\n");
	});

	test("maps a repaired word to only its constituent glyphs in the native text layer", async () => {
		const data = createPdfFixture([wrappedPage]);
		const parsed = await parsePdf(data, runtime);
		const source = createPdfSourceFromParsed("Original.pdf", parsed, "vault");
		const start = parsed.text.indexOf("electromagnetic");
		const link = source.createSourceLink(start, start + "electromagnetic".length);
		// The wrap-only hyphen is absent from reconstructed source text and isn't painted.
		expect(selectedRawText(link, await rawPageText(data), parsed)).toBe("electromagnetic");
	});

	test("maps partial-word offsets rather than selecting the whole text item", async () => {
		const data = createPdfFixture([
			{ text: [{ text: "An observatory opens.", x: 40, y: 700 }] },
		]);
		const parsed = await parsePdf(data, runtime);
		const source = createPdfSourceFromParsed("Original.pdf", parsed, "vault");
		const start = parsed.text.indexOf("servat");
		expect(
			selectedRawText(
				source.createSourceLink(start, start + 6),
				await rawPageText(data),
				parsed,
			),
		).toBe("servat");
	});

	test("maps expanded ligatures to one original glyph in the native text layer", async () => {
		const data = createPdfFixture([{ text: [{ text: "An ofﬁce opens.", x: 40, y: 700 }] }]);
		const parsed = await parsePdf(data, runtime);
		expect(parsed.text).toBe("An office opens.");
		const source = createPdfSourceFromParsed("Ligature.pdf", parsed, "vault");
		const raw = await rawPageText(data);
		expect(raw.join("")).toContain("ofﬁce");
		const start = parsed.text.indexOf("fi");
		// A single requested character inside the expanded ligature must select
		// the whole original glyph, not the following character by accident.
		expect(selectedRawText(source.createSourceLink(start + 1, start + 2), raw, parsed)).toBe(
			"ﬁ",
		);
	});

	test("keeps line-order independent two-column prose readable", async () => {
		const data = createPdfFixture([
			{
				// Intentionally row-major content stream, as found in some real PDFs.
				text: [
					{ text: "The left column opens", x: 40, y: 700 },
					{ text: "The right column opens", x: 330, y: 700 },
					{ text: "with quiet observation", x: 40, y: 686 },
					{ text: "with a different idea", x: 330, y: 686 },
					{ text: "and ends here.", x: 40, y: 672 },
					{ text: "and ends elsewhere.", x: 330, y: 672 },
				],
			},
		]);
		const parsed = await parsePdf(data, runtime);
		expect(parsed.text).toBe(
			"The left column opens with quiet observation and ends here.\n\n" +
				"The right column opens with a different idea and ends elsewhere.",
		);
		const source = createPdfSourceFromParsed("Columns.pdf", parsed, "vault");
		// A text selector recovers only left-column spans even with interleaved native items.
		const link = source.createSourceLink(0, parsed.text.indexOf("\n\n"));
		expect(link).toContain("#page=1&selector%28");
		expect(selectedRawText(link, await rawPageText(data), parsed)).toBe(
			"The left column openswith quiet observationand ends here.",
		);
	});

	test("retains a first-page fallback while resolving a cross-page passage", async () => {
		const data = createPdfFixture([
			{ text: [{ text: "A first page ends here.", x: 40, y: 700 }] },
			{ text: [{ text: "A second page opens here.", x: 40, y: 700 }] },
		]);
		const parsed = await parsePdf(data, runtime);
		const source = createPdfSourceFromParsed("Pages.pdf", parsed, "vault");
		const start = parsed.text.indexOf("A second");
		expect(source.createSourceLink(start, parsed.text.length)).toContain("#page=2&selector%28");
		const link = source.createSourceLink(0, parsed.text.length);
		expect(link).toContain("#page=1&selector%28");
		const selector = parsePdfLink(link.match(/<(.+)>/)?.[1] ?? "")?.selector;
		if (!selector) throw new Error("Expected selector");
		const resolved = resolvePdfSelector(createPdfAnchorIndex(parsed), selector);
		expect(resolved.status).toBe("resolved");
		if (resolved.status === "resolved")
			expect([...new Set(resolved.ranges.map((range) => range.pageNumber))]).toEqual([1, 2]);
	});

	test("uses the visible CropBox origin for two-column reading order", async () => {
		const data = createPdfFixture([
			{
				cropBox: [200, 100, 600, 700],
				text: [
					{ text: "First left", x: 220, y: 660 },
					{ text: "Second right", x: 430, y: 660 },
					{ text: "keeps going", x: 220, y: 646 },
					{ text: "also flows", x: 430, y: 646 },
					{ text: "and ends.", x: 220, y: 632 },
					{ text: "then ends.", x: 430, y: 632 },
				],
			},
		]);
		const parsed = await parsePdf(data, runtime);
		expect(parsed.text).toBe(
			"First left keeps going and ends.\n\nSecond right also flows then ends.",
		);
		const source = createPdfSourceFromParsed("Cropped.pdf", parsed, "vault");
		expect(
			selectedRawText(
				source.createSourceLink(0, "First left".length),
				await rawPageText(data),
				parsed,
			),
		).toBe("First left");
	});

	test("normalizes page rotation without disturbing native selection offsets", async () => {
		const data = createPdfFixture([
			{
				rotate: 90,
				text: [
					{ text: "A rotated electro-", x: 112, y: 40, matrix: [0, 1, -1, 0, 112, 40] },
					{
						text: "magnetic signal remains clear.",
						x: 126,
						y: 40,
						matrix: [0, 1, -1, 0, 126, 40],
					},
				],
			},
		]);
		const parsed = await parsePdf(data, runtime);
		expect(parsed.text).toBe("A rotated electromagnetic signal remains clear.");
		const source = createPdfSourceFromParsed("Rotated.pdf", parsed, "vault");
		const start = parsed.text.indexOf("electromagnetic");
		expect(
			selectedRawText(
				source.createSourceLink(start, start + "electromagnetic".length),
				await rawPageText(data),
				parsed,
			),
		).toBe("electromagnetic");
	});

	test("creates a portable page link for external PDFs", async () => {
		const parsed = await parsePdf(createPdfFixture([wrappedPage]), runtime);
		const url = new URL("./fixtures/Original%20%231.pdf", import.meta.url);
		const source = createPdfSourceFromParsed(fileURLToPath(url), parsed, "external");
		expect(source.createSourceLink(0, parsed.text.length)).toStartWith(
			`[↗](<${url.href}#page=1&selector%28`,
		);
	});

	test("does not detach the caller's original PDF buffer", async () => {
		const data = createPdfFixture([wrappedPage]);
		const length = data.byteLength;
		await parsePdf(data, runtime);
		expect(data.byteLength).toBe(length);
		expect(new TextDecoder().decode(data.slice(0, 8))).toBe("%PDF-1.4");
	});

	test.each([
		["blank", { text: [] }],
		["image-only", { text: [], image: true }],
	] as const)("rejects %s PDFs with actionable OCR guidance", async (_label, page) => {
		const error = await parsePdf(createPdfFixture([page]), runtime).catch(
			(error: unknown) => error,
		);
		expect(error).toBeInstanceOf(Error);
		expect(error instanceof Error ? error.message : "").toMatch(/no searchable text.*OCR/);
	});

	test("rejects malformed files with a useful PDF error", async () => {
		const data = new TextEncoder().encode("not a PDF").buffer as ArrayBuffer;
		const error = await parsePdf(data, runtime).catch((error: unknown) => error);
		expect(error).toBeInstanceOf(Error);
		expect(error instanceof Error ? error.message : "").toMatch(/not a readable PDF/);
	});
});
