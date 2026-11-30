import { describe, expect, it } from "bun:test";
import type { ParsedEpub } from "./epubParser";
import { createEpubSourceFromParsed } from "./epubSource";

describe("createEpubSourceFromParsed", () => {
	it("maps EPUB structure into matcher segments and ignorable semantic ranges", () => {
		const fullText = "Body text3 here.\n\nEndnote text here.";
		const noteMarker = fullText.indexOf("3");
		const endnoteStart = fullText.indexOf("Endnote");
		const epub: ParsedEpub = {
			spine: [
				{
					textOffset: 0,
					textLength: endnoteStart - 2,
					linear: true,
					semantics: {
						category: "bodymatter",
						epubTypes: ["bodymatter"],
						roles: [],
					},
				},
				{
					textOffset: endnoteStart,
					textLength: fullText.length - endnoteStart,
					linear: true,
					semantics: {
						category: "backmatter",
						epubTypes: ["backmatter", "rearnotes"],
						roles: ["doc-endnotes"],
					},
				},
			],
			semanticRanges: [
				{
					startPosition: 0,
					endPosition: noteMarker,
					linear: true,
					category: "bodymatter",
					epubTypes: ["bodymatter"],
					roles: [],
				},
				{
					startPosition: noteMarker,
					endPosition: noteMarker + 1,
					linear: true,
					category: "backmatter",
					epubTypes: ["bodymatter", "noteref"],
					roles: ["doc-noteref"],
				},
				{
					startPosition: noteMarker + 1,
					endPosition: endnoteStart - 2,
					linear: true,
					category: "bodymatter",
					epubTypes: ["bodymatter"],
					roles: [],
				},
				{
					startPosition: endnoteStart,
					endPosition: fullText.length,
					linear: true,
					category: "backmatter",
					epubTypes: ["backmatter", "rearnotes"],
					roles: ["doc-endnotes"],
				},
			],
			fullText,
		};

		const source = createEpubSourceFromParsed("book.epub", epub, "vault");

		expect(source.segments?.map((segment) => segment.contentKind)).toEqual([
			"main",
			"ancillary",
		]);
		expect(
			source.semanticRanges?.find((range) => range.startOffset === noteMarker),
		).toMatchObject({
			contentKind: "ancillary",
			ignoreForMatching: true,
		});
		expect(source.semanticRanges?.at(-1)).toMatchObject({
			contentKind: "ancillary",
		});
		const link = source.createSourceLink(0, noteMarker + 7);
		expect(link).toContain("exact=Body%20text3%20here.");
	});

	it('treats linear="no" bodymatter as ancillary', () => {
		const epub: ParsedEpub = {
			spine: [
				{
					textOffset: 0,
					textLength: 14,
					linear: false,
					semantics: {
						category: "bodymatter",
						epubTypes: ["bodymatter"],
						roles: [],
					},
				},
			],
			semanticRanges: [],
			fullText: "Auxiliary text",
		};

		const source = createEpubSourceFromParsed("book.epub", epub, "vault");

		expect(source.segments?.[0]?.contentKind).toBe("ancillary");
	});
});
