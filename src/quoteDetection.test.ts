import { describe, it, expect } from "bun:test";
import { detectQuoteParagraphs } from "./quoteDetection";

/** Exercise replacement offsets as well as detection: unrelated bytes must survive. */
function replaceDetectedQuotes(content: string): string {
	for (const quote of detectQuoteParagraphs(content).reverse()) {
		content = `${content.slice(0, quote.startOffset)}> Replacement.${content.slice(quote.endOffset)}`;
	}
	return content;
}

describe("detectQuoteParagraphs", () => {
	it("never reaches across an empty directive into the next paragraph", () => {
		for (const directive of [
			"quote",
			"quote   ",
			"quote:",
			"quote paragraph",
			"quote paragraph:",
		]) {
			const content = `${directive}\n\nThe quick brown fox jumps over the lazy dog.`;
			expect(detectQuoteParagraphs(content)).toEqual([]);
			expect(replaceDetectedQuotes(content)).toBe(content);
		}
	});

	it("requires dictated text on the directive's own first line", () => {
		const content = "quote\nThe quick brown fox jumps over the lazy dog.";
		expect(replaceDetectedQuotes(content)).toBe(content);
	});

	it("preserves an adjacent fenced code block when replacing a directive", () => {
		const content = "quote The quick brown fox.\n```ts\nimportant()\n```";
		expect(detectQuoteParagraphs(content)[0]?.rawText).toBe("The quick brown fox.");
		expect(replaceDetectedQuotes(content)).toBe("> Replacement.\n```ts\nimportant()\n```");
	});

	it.each([
		"$$\nx = y\nquote Literal math text.\n$$",
		"  $$x = y$$",
		"$$\nx = y\\$$\nquote The escaped dollars did not close this block.\n$$",
		'<PRE class="literal">\n\nquote Literal preformatted text.\n</pre>',
		"<textarea>\nquote Literal textarea contents.\n</textarea>",
		"<div>\nquote Raw HTML block contents.\n</div>",
		'<span class="example">\nquote Standalone HTML block contents.\n</span>',
	])("preserves a literal block and neighboring directives: %s", (block) => {
		const content = ["quote Replace these words.", block, "", "quote Replace these too."].join(
			"\n",
		);
		expect(replaceDetectedQuotes(content)).toBe(
			["> Replacement.", block, "", "> Replacement."].join("\n"),
		);
		expect(replaceDetectedQuotes(block)).toBe(block);
	});

	it.each(["$$", "<pre>"])("preserves an unterminated literal block: %s", (opener) => {
		const block = opener + "\nquote Leave these words alone.";
		expect(replaceDetectedQuotes(block)).toBe(block);
	});

	it("handles a same-line terminator before a later directive", () => {
		for (const block of ["$$x = y$$", "<pre>Literal text</pre>"]) {
			expect(replaceDetectedQuotes(block + "\nquote Replace me.")).toBe(
				block + "\n> Replacement.",
			);
		}
	});

	it("does not interpret an autolink as the start of an HTML block", () => {
		const link = "<https://example.com>";
		expect(replaceDetectedQuotes(link + "\nquote Replace me.")).toBe(link + "\n> Replacement.");
	});

	it("stops multiline directives before other Markdown blocks without requiring a blank line", () => {
		for (const block of [
			"# Heading",
			"> Existing quotation",
			"- List item",
			"1. Numbered item",
			"***",
			"<div>HTML block</div>",
			"[reference]: https://example.com",
			"| Table row |",
			"    indentedCode()",
		]) {
			const content = `quote The quick brown fox\njumps over the lazy dog.\n${block}`;
			expect(detectQuoteParagraphs(content)[0]?.rawText).toBe(
				"The quick brown fox\njumps over the lazy dog.",
			);
			expect(replaceDetectedQuotes(content)).toBe(`> Replacement.\n${block}`);
		}
	});

	it("keeps adjacent directives independent", () => {
		const content = "quote First quoted passage.\nquote Second quoted passage.";
		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"First quoted passage.",
			"Second quoted passage.",
		]);
		expect(replaceDetectedQuotes(content)).toBe("> Replacement.\n> Replacement.");
	});

	it("preserves unprefixed GFM table headers, delimiters, and directive-looking cells", () => {
		for (const table of [
			"Header A | Header B\n--- | ---\nquote Keep these words | Cell B",
			"Header A | Header B\n--- | ---\nquote Keep this one-cell body row",
			"Header A | Header B\n:--- | ---:\nCell A | Cell B",
			"| Header A |\n| --- |\n| quote Keep these words |",
		]) {
			const content = `quote Matching prose starts here.\n${table}`;
			expect(replaceDetectedQuotes(content)).toBe(`> Replacement.\n${table}`);
		}
	});

	it("does not interpret a table header beginning with quote as a directive", () => {
		const content = "quote Header words | Other header\n--- | ---\nCell A | Cell B";
		expect(replaceDetectedQuotes(content)).toBe(content);
	});

	it("leaves a directive inside a possible multiline setext heading unchanged", () => {
		for (const underline of ["---", "==="]) {
			for (const middle of ["", "Heading\n", "continued prose\nHeading\n"]) {
				const content = `quote Matching prose starts here.\n${middle}${underline}`;
				expect(replaceDetectedQuotes(content)).toBe(content);
			}
		}
	});

	it("can replace a directive before a separate setext heading", () => {
		const content = "quote Matching prose starts here.\n\nHeading\n---";
		expect(replaceDetectedQuotes(content)).toBe("> Replacement.\n\nHeading\n---");
	});

	it("ignores HTML and Obsidian comments and preserves their delimiters", () => {
		for (const [opening, closing] of [
			["<!--", "-->"],
			["%%", "%%"],
		]) {
			const comment = `${opening}\nquote Do not replace these words.\n${closing}`;
			const content = `quote Replace these words.\n${comment}\nquote Replace these too.`;
			expect(replaceDetectedQuotes(content)).toBe(
				`> Replacement.\n${comment}\n> Replacement.`,
			);
			expect(replaceDetectedQuotes(comment)).toBe(comment);
		}
	});

	it("leaves directives intersecting inline comments unchanged", () => {
		for (const comment of ["<!-- private -->", "%% private %%"]) {
			const content = `quote A quoted passage ${comment} with private commentary.`;
			expect(replaceDetectedQuotes(content)).toBe(content);
		}
	});

	it("keeps an unterminated comment literal through the end of the note", () => {
		for (const opening of ["<!--", "%%"]) {
			const content = `${opening}\nquote Do not replace these words.`;
			expect(replaceDetectedQuotes(content)).toBe(content);
		}
	});

	it("does not let comment-looking text inside fences hide later directives", () => {
		const content = "```\n<!-- %%\n```\nquote Actual quoted words.";
		expect(replaceDetectedQuotes(content)).toBe("```\n<!-- %%\n```\n> Replacement.");
	});

	it("preserves CRLF boundaries and supports ordinary multiline dictated prose", () => {
		const content = "quote First line of prose\r\ncontinues on this line.\r\n# Heading\r\n";
		expect(detectQuoteParagraphs(content)[0]?.rawText).toBe(
			"First line of prose\ncontinues on this line.",
		);
		expect(replaceDetectedQuotes(content)).toBe("> Replacement.\r\n# Heading\r\n");
	});

	it("should detect a single quote paragraph", () => {
		const content = `quote This is a test quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("This is a test quote");
		expect(result[0]?.startOffset).toBe(0);
		expect(result[0]?.endOffset).toBe(content.length);
		expect(result[0]?.expandTo).toBe("sentence");
	});

	it("should detect multiple quote paragraphs separated by blank lines", () => {
		const content = `quote First quote

quote Second quote

Some other content`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(2);
		expect(result[0]?.rawText).toBe("First quote");
		expect(result[1]?.rawText).toBe("Second quote");
	});

	it("stops after the requested number of directives", () => {
		const content = Array.from({ length: 20 }, (_, index) => `quote Item ${index}`).join(
			"\n\n",
		);
		const result = detectQuoteParagraphs(content, 3);

		expect(result.map((quote) => quote.rawText)).toEqual(["Item 0", "Item 1", "Item 2"]);
	});

	it("should handle quotes with multiple lines", () => {
		const content = `quote This is a quote
that spans multiple lines
and continues here`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		// The regex should capture everything until EOF when there's no blank line
		const expectedText = "This is a quote\nthat spans multiple lines\nand continues here";
		expect(result[0]?.rawText).toBe(expectedText);
	});

	it("should return empty array for content with no quotes", () => {
		const content = `This is just regular content
with no quotes at all`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(0);
	});

	it("should return empty array for empty content", () => {
		const content = "";
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(0);
	});

	it("should handle quotes at different positions", () => {
		const content = `Some preamble text

quote A quote in the middle

More content

quote Another quote at the end`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(2);
		expect(result[0]?.rawText).toBe("A quote in the middle");
		expect(result[1]?.rawText).toBe("Another quote at the end");
	});

	it("should trim whitespace from quote text", () => {
		const content = `quote    Extra spaces here   `;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("Extra spaces here");
	});

	it("should handle quote at end of file without trailing newline", () => {
		const content = `quote Final quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("Final quote");
	});

	it("should handle case-insensitive quote detection", () => {
		const content = `QUOTE Uppercase quote

Quote Mixed case quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(2);
		expect(result[0]?.rawText).toBe("Uppercase quote");
		expect(result[1]?.rawText).toBe("Mixed case quote");
	});

	it("should correctly calculate offsets", () => {
		const content = `Preamble

quote First quote

Middle text

quote Second quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(2);
		// First quote starts after "Preamble\n\n"
		const firstQuote = result[0];
		const secondQuote = result[1];
		expect(firstQuote).toBeDefined();
		expect(secondQuote).toBeDefined();
		if (firstQuote && secondQuote) {
			expect(firstQuote.startOffset).toBeGreaterThan(0);
			expect(firstQuote.endOffset).toBeGreaterThan(firstQuote.startOffset);
			// Second quote starts after first quote and middle text
			expect(secondQuote.startOffset).toBeGreaterThan(firstQuote.endOffset);
			expect(secondQuote.endOffset).toBeGreaterThan(secondQuote.startOffset);
		}
	});

	it("should handle quote with colon after it", () => {
		const content = `Quote: The quick brown fox`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("The quick brown fox");
	});

	it("should handle quote with comma after it", () => {
		const content = `Quote, the quick brown fox`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("the quick brown fox");
	});

	it("should handle quote with period after it", () => {
		const content = `Quote. The quick brown fox`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("The quick brown fox");
	});

	it("should handle mixed punctuation styles in multiple quotes", () => {
		const content = `Quote: First quote text

quote, second quote text

QUOTE. Third quote text`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(3);
		expect(result[0]?.rawText).toBe("First quote text");
		expect(result[1]?.rawText).toBe("second quote text");
		expect(result[2]?.rawText).toBe("Third quote text");
	});

	it("should detect 'quote paragraph' syntax with paragraph expansion", () => {
		const content = `quote paragraph This is a paragraph quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(1);
		expect(result[0]?.rawText).toBe("This is a paragraph quote");
		expect(result[0]?.expandTo).toBe("paragraph");
	});

	it("should handle 'quote paragraph' case-insensitively", () => {
		const content = `Quote Paragraph The quick brown fox

QUOTE PARAGRAPH Another paragraph quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(2);
		expect(result[0]?.rawText).toBe("The quick brown fox");
		expect(result[0]?.expandTo).toBe("paragraph");
		expect(result[1]?.rawText).toBe("Another paragraph quote");
		expect(result[1]?.expandTo).toBe("paragraph");
	});

	it("should handle 'quote paragraph' with punctuation", () => {
		const content = `quote paragraph: The quick brown fox

quote paragraph, second quote

quote paragraph. third quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(3);
		expect(result[0]?.rawText).toBe("The quick brown fox");
		expect(result[0]?.expandTo).toBe("paragraph");
		expect(result[1]?.rawText).toBe("second quote");
		expect(result[1]?.expandTo).toBe("paragraph");
		expect(result[2]?.rawText).toBe("third quote");
		expect(result[2]?.expandTo).toBe("paragraph");
	});

	it("should handle mixed regular and paragraph quotes", () => {
		const content = `quote Regular sentence quote

quote paragraph Paragraph quote

quote Another regular quote`;
		const result = detectQuoteParagraphs(content);

		expect(result).toHaveLength(3);
		expect(result[0]?.rawText).toBe("Regular sentence quote");
		expect(result[0]?.expandTo).toBe("sentence");
		expect(result[1]?.rawText).toBe("Paragraph quote");
		expect(result[1]?.expandTo).toBe("paragraph");
		expect(result[2]?.rawText).toBe("Another regular quote");
		expect(result[2]?.expandTo).toBe("sentence");
	});

	it("ignores directives in YAML frontmatter", () => {
		const content = `---
quote: metadata value
---

quote Actual dictated text`;
		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"Actual dictated text",
		]);
	});

	it("recognizes frontmatter after a BOM and with trailing delimiter whitespace", () => {
		const content = `\uFEFF---${"  "}
quote: metadata value
...${"\t"}

quote Actual dictated text`;
		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"Actual dictated text",
		]);
	});

	it("ignores directives in fenced code blocks", () => {
		const content = `Example:

\`\`\`markdown
quote This is documentation, not a directive
\`\`\`

quote This one should be processed`;
		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"This one should be processed",
		]);
	});

	it("does not close a code fence when the marker has trailing content", () => {
		const content = `\`\`\`markdown
\`\`\`not-a-close
quote This remains literal code
\`\`\`

quote This should be processed`;

		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"This should be processed",
		]);
	});

	it("requires a tilde closing fence to use the same marker and sufficient length", () => {
		const content = `~~~~markdown
~~~
quote Still inside after the short marker
\`\`\`\`
quote Still inside after the wrong marker
~~~~${"   "}

quote Outside the fence`;

		expect(detectQuoteParagraphs(content).map((quote) => quote.rawText)).toEqual([
			"Outside the fence",
		]);
	});
});
