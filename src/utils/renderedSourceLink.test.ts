import { describe, expect, it } from "bun:test";
import { sourceHrefForRenderedLink } from "./renderedSourceLink";
import { createSelector, encodeSelector } from "./textQuoteSelector";
import { parsePdfLink } from "./pdfLinkParser";

function markdown(...hrefs: string[]): string {
	return hrefs.map((href) => `> passage [↗](<${href}>)`).join("\n");
}

describe("rendered source link recovery", () => {
	it("recovers a percent filename without decoding its literal %20 as a space", () => {
		const raw = "Books/literal%2520name.pdf#page=1";
		const recovered = sourceHrefForRenderedLink(decodeURI(raw), markdown(raw));
		expect(recovered).toBe(raw);
		expect(parsePdfLink(recovered!)?.pdfPath).toBe("Books/literal%20name.pdf");
	});
	it("prefers decoded evidence over a different destination that matches literally", () => {
		const literalPercent = "Books/literal%2520name.pdf#page=1";
		const actualSpace = "Books/literal%20name.pdf#page=1";
		expect(
			sourceHrefForRenderedLink(
				decodeURI(literalPercent),
				markdown(actualSpace, literalPercent),
			),
		).toBe(literalPercent);
		expect(
			sourceHrefForRenderedLink(
				decodeURI(actualSpace),
				markdown(actualSpace, literalPercent),
			),
		).toBe(actualSpace);
	});
	it("preserves literal percent sequences in selector text alongside reserved punctuation", () => {
		const exact = "Use %20 literally, & keep # and = (plus 50%).";
		const raw = `Paper.pdf#page=2&${encodeSelector(createSelector(exact, "Before ", " after.")).slice(1)}`;
		const recovered = sourceHrefForRenderedLink(decodeURI(raw), markdown(raw));
		expect(recovered).toBe(raw);
		expect(parsePdfLink(recovered!)?.selector?.exact).toBe(exact);
	});
	it("handles Unicode filenames and encoded parentheses in EPUB selectors", () => {
		const raw = `Caf%C3%A9%20%28notes%29.epub${encodeSelector(createSelector("日本語の引用 & a, b # c"))}`;
		expect(sourceHrefForRenderedLink(decodeURI(raw), markdown(raw))).toBe(raw);
	});
	it("falls back to a unique unchanged raw href when the renderer did not decode it", () => {
		const raw = "A%20book.pdf#page=3";
		expect(sourceHrefForRenderedLink(raw, markdown(raw))).toBe(raw);
	});
	it("deduplicates identical links appearing repeatedly in a section", () => {
		const raw = "A%20book.pdf#page=3";
		expect(sourceHrefForRenderedLink(decodeURI(raw), markdown(raw, raw))).toBe(raw);
	});
	it("does not choose between distinct raw links with the same rendered href", () => {
		expect(
			sourceHrefForRenderedLink(
				"A book.pdf#page=3",
				markdown("A%20book.pdf#page=3", "A book.pdf#page=3"),
			),
		).toBeNull();
	});
	it("does not guess when no source link matches", () => {
		expect(
			sourceHrefForRenderedLink("Another.pdf#page=2", markdown("Original.pdf#page=1")),
		).toBeNull();
	});
	it("requires source context before recovering an anchored rendered href", () => {
		const raw = `Book.pdf#page=1&${encodeSelector(createSelector("literal%20phrase means something")).slice(1)}`;
		const rendered = decodeURI(raw);
		expect(parsePdfLink(rendered)?.selector?.exact).toBe("literal phrase means something");
		expect(sourceHrefForRenderedLink(rendered)).toBeNull();
		expect(sourceHrefForRenderedLink(rendered, "unrelated source")).toBeNull();
		expect(sourceHrefForRenderedLink(rendered, markdown(raw))).toBe(raw);
	});
	it("requires source context for legacy selections in percent-named files too", () => {
		const raw = "Books/literal%2520name.pdf#page=1&selection=1,0,2,4";
		const rendered = decodeURI(raw);
		expect(sourceHrefForRenderedLink(rendered)).toBeNull();
		expect(sourceHrefForRenderedLink(rendered, "")).toBeNull();
		expect(sourceHrefForRenderedLink(rendered, markdown(raw))).toBe(raw);
	});
	it.each(["bad%.pdf", "bad%2.pdf", "bad%GG.pdf", "bad%E0%A4.pdf"])(
		"ignores malformed escapes without throwing: %s",
		(raw) => {
			expect(sourceHrefForRenderedLink(raw, markdown(raw))).toBeNull();
			expect(sourceHrefForRenderedLink("safe.pdf", markdown(raw, "safe.pdf"))).toBe(
				"safe.pdf",
			);
		},
	);
});
