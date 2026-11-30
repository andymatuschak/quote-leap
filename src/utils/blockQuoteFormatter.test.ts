import { describe, expect, it } from "bun:test";
import type { SourceDocument } from "../sources/types";
import type { MatchResult } from "../types";
import { formatBlockQuoteWithSource } from "./blockQuoteFormatter";

function match(passageText: string): MatchResult {
	return {
		passageText,
		passageStart: 2,
		passageEnd: 20,
	};
}

function source(onLink?: (start: number, end: number) => void): SourceDocument {
	return {
		textContent: "",
		createSourceLink(start, end) {
			onLink?.(start, end);
			return "[↗](<book.epub#selector%28exact=test%29>)";
		},
	};
}

describe("formatBlockQuoteWithSource", () => {
	it("lets Markdown reflow ordinary source line breaks", () => {
		expect(formatBlockQuoteWithSource(match("First line\nSecond line"), source())).toBe(
			"> First line\n> Second line [↗](<book.epub#selector%28exact=test%29>)",
		);
	});

	it("preserves paragraph breaks inside the block quote", () => {
		expect(
			formatBlockQuoteWithSource(match("First paragraph.\n\nSecond paragraph."), source()),
		).toBe(
			"> First paragraph.\n> \n> Second paragraph. [↗](<book.epub#selector%28exact=test%29>)",
		);
	});

	it("links the complete expanded source range", () => {
		let linkedRange: [number, number] | undefined;
		formatBlockQuoteWithSource(
			match("Quotation."),
			source((start, end) => {
				linkedRange = [start, end];
			}),
		);
		expect(linkedRange).toEqual([2, 20]);
	});

	it("escapes source text that Markdown would otherwise activate", () => {
		const passage =
			"![remote](https://example.com/pixel) <img src=x> ![[Private note]] [!NOTE] **bold** &copy;";
		expect(formatBlockQuoteWithSource(match(passage), source())).toBe(
			"> !\\[remote\\](https://example.com/pixel) \\<img src\\=x\\> !\\[\\[Private note\\]\\] \\[!NOTE\\] \\*\\*bold\\*\\* &amp;copy; [↗](<book.epub#selector%28exact=test%29>)",
		);
	});

	it("escapes list markers at the start of quoted source lines", () => {
		expect(formatBlockQuoteWithSource(match("- first\n1. second"), source())).toBe(
			"> \\- first\n> 1\\. second [↗](<book.epub#selector%28exact=test%29>)",
		);
	});
});
