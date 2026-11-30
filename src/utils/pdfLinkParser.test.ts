import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import { parsePdfLink } from "./pdfLinkParser";
import { createSelector, encodeSelector } from "./textQuoteSelector";

describe("PDF citation parsing", () => {
	it("roundtrips shared text selectors with reserved characters and page fallback", () => {
		const selector = createSelector("A (book), #chapter & phrase=here", "Before ", " after.");
		expect(
			parsePdfLink(
				`<Books/a%20%23%20%28b%29.pdf#page=3&${encodeSelector(selector).slice(1)}>`,
			),
		).toEqual({
			pdfPath: "Books/a # (b).pdf",
			isVaultPath: true,
			page: 3,
			selector: { exact: selector.exact, prefix: selector.prefix, suffix: selector.suffix },
		});
	});
	it("accepts selectors without a page hint and complete literal delimiters", () => {
		expect(
			parsePdfLink("book.pdf#selector(type=TextQuoteSelector,exact=some%20text)")?.selector
				?.exact,
		).toBe("some text");
	});
	it("reads legacy positional links without converting their identity", () => {
		expect(parsePdfLink("book.PDF#page=2&selection=1,4,3,9")).toEqual({
			pdfPath: "book.PDF",
			isVaultPath: true,
			page: 2,
			selection: [1, 4, 3, 9],
		});
	});
	it("accepts plain PDF links and page links for normal navigation", () => {
		expect(parsePdfLink("book.pdf")).toEqual({ pdfPath: "book.pdf", isVaultPath: true });
		expect(parsePdfLink("book.pdf#page=9")?.page).toBe(9);
	});
	it("distinguishes explicit local external URLs", () => {
		const url = new URL("./fixtures/a%20book.pdf", import.meta.url);
		expect(parsePdfLink(`${url.href}#page=2`)).toEqual({
			pdfPath: fileURLToPath(url),
			isVaultPath: false,
			page: 2,
		});
	});
	it.each([
		"../book.pdf",
		"folder/../book.pdf",
		"%2E%2E/book.pdf",
		"/book.pdf",
		"C:/book.pdf",
		"folder%5Cbook.pdf",
		"book%00.pdf",
		"https://example.org/book.pdf",
		"book.epub",
		"file://server/path/book.pdf",
		"file:////server/path/book.pdf",
		"file://localhost/book.pdf",
		"book%.pdf",
		new URL("./fixtures/book.pdf?foo=bar#page=1", import.meta.url).href,
	])("rejects unsafe paths: %s", (href) => {
		expect(parsePdfLink(href)).toBeNull();
	});
	it.each([
		"page=0",
		"page=-1",
		"page=1.1",
		"page=9007199254740992",
		"page=1&page=2",
		"page=1&",
		"selection=1,2,3,4",
		"page=1&selection=3,4,1,2",
		"page=1&selection=1,4,1,4",
		"page=1&selection=1,2,3",
		"page=1&selection=1,2,3,-4",
		"page=1&foo=bar",
		"page=1&selector%28type=TextQuoteSelector,exact=broken",
		"page=1&selector%28type=TextQuoteSelector,exact=%GG%29",
		"page=1&selector%28type=TextQuoteSelector,exact=one,exact=two%29",
		"page=1&selector%28type=Other,exact=one%29",
		"selector%28exact=one%29",
		"selector%28type=TextQuoteSelector,exact=%20%29",
		"page=1&selection=1,2,3,4&selector%28type=TextQuoteSelector,exact=one%29",
	])("fails closed on malformed anchors: %s", (fragment) => {
		expect(parsePdfLink(`book.pdf#${fragment}`)).toBeNull();
	});
	it("bounds selector and context lengths before resolution", () => {
		expect(
			parsePdfLink(`book.pdf${encodeSelector(createSelector("x".repeat(16_385)))}`),
		).toBeNull();
		expect(
			parsePdfLink(
				`book.pdf${encodeSelector(createSelector("valid quote", "x".repeat(257)))}`,
			),
		).toBeNull();
	});
});
