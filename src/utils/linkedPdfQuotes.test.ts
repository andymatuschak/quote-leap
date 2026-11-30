import { expect, test } from "bun:test";
import { collectLinkedPdfQuotes } from "./linkedPdfQuotes";
import { encodeSelector, createSelector } from "./textQuoteSelector";

const citation = (text = "the exact quoted passage", page = 2) =>
	`[↗](<Book.pdf#page=${page}&${encodeSelector(createSelector(text)).slice(1)}>)`;
const collect = (markdown: string) =>
	collectLinkedPdfQuotes(markdown, "Book.pdf", (link) => link.pdfPath);

test("only companion blockquote citations are collected, not prose or code", () => {
	const markdown = `${citation()}\n> ${citation()}\n\n\`\`\`md\n> ${citation("a different quote here")}\n\`\`\`\n> \`\`\`md\n> ${citation("another code example here")}\n> \`\`\``;
	expect(collect(markdown).links).toHaveLength(1);
});

test("text identity ignores stale page hints; legacy selections remain supported", () => {
	const result = collect(
		`> ${citation()}\n> ${citation(undefined, 5)}\n> [↗](<Book.pdf#page=3&selection=1,0,2,8>)\n> [↗](<Other.pdf#page=1&selection=1,0,2,8>)`,
	);
	expect(result.links).toHaveLength(2);
	expect(result.links[1]?.selection).toEqual([1, 0, 2, 8]);
});

test("bounds unique highlights without counting duplicates", () => {
	const markdown = Array.from(
		{ length: 102 },
		(_, i) => `> ${citation(`different quotation number ${i}`)}`,
	).join("\n");
	const result = collect(markdown);
	expect(result.links).toHaveLength(100);
	expect(result.truncated).toBe(true);
});

test("does not resolve external citations automatically", () => {
	let resolutions = 0;
	const result = collectLinkedPdfQuotes(
		`> ${citation().replace("Book.pdf", "file:///private/book.pdf")}`,
		"Book.pdf",
		() => {
			resolutions++;
			return "Book.pdf";
		},
	);
	expect(result.links).toHaveLength(0);
	expect(resolutions).toBe(0);
});
