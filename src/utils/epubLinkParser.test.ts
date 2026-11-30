import { describe, it, expect } from "bun:test";
import { fileURLToPath } from "url";
import { parseEpubLink, parseTextQuoteSelector } from "./epubLinkParser";

// Derive local URLs from this module so fixtures have a drive on Windows.
function externalUrl(encodedFilename: string): string {
	return new URL(`./fixtures/${encodedFilename}`, import.meta.url).href;
}

describe("epubLinkParser", () => {
	describe("parseTextQuoteSelector", () => {
		it("should parse encoded parentheses format", () => {
			const result = parseTextQuoteSelector(
				"selector%28type=TextQuoteSelector,exact=hello%20world%29",
			);
			expect(result).toEqual({ exact: "hello world" });
		});

		it("should parse encoded format with prefix and suffix", () => {
			const result = parseTextQuoteSelector(
				"selector%28type=TextQuoteSelector,exact=test,prefix=before%20,suffix=%20after%29",
			);
			expect(result).toEqual({
				exact: "test",
				prefix: "before ",
				suffix: " after",
			});
		});

		it("should parse literal parentheses format (backwards compat)", () => {
			const result = parseTextQuoteSelector("selector(type=TextQuoteSelector,exact=hello)");
			expect(result).toEqual({ exact: "hello" });
		});

		it("should handle truncated selector (missing closing paren)", () => {
			const result = parseTextQuoteSelector("selector(type=TextQuoteSelector,exact=hello");
			expect(result).toEqual({ exact: "hello" });
		});

		it("should return null for non-selector fragments", () => {
			expect(parseTextQuoteSelector("page=5")).toBeNull();
			expect(parseTextQuoteSelector("chapter1")).toBeNull();
			expect(parseTextQuoteSelector("")).toBeNull();
		});

		it("should handle special characters in values", () => {
			const result = parseTextQuoteSelector(
				"selector%28type=TextQuoteSelector,exact=caf%C3%A9%20r%C3%A9sum%C3%A9%29",
			);
			expect(result).toEqual({ exact: "café résumé" });
		});

		it("should handle encoded equals signs in values", () => {
			const result = parseTextQuoteSelector(
				"selector%28type=TextQuoteSelector,exact=a%3Db%29",
			);
			expect(result).toEqual({ exact: "a=b" });
		});
	});

	describe("parseEpubLink", () => {
		describe("file:// URLs", () => {
			it("should parse basic file:// URL", () => {
				const url = externalUrl("book.epub");
				const result = parseEpubLink(url);
				expect(result).toEqual({
					epubPath: fileURLToPath(url),
					isVaultPath: false,
				});
			});

			it("should parse file:// URL with selector", () => {
				const url = `${externalUrl("book.epub")}#selector%28type=TextQuoteSelector,exact=hello%29`;
				const result = parseEpubLink(url);
				expect(result).toEqual({
					epubPath: fileURLToPath(new URL(url)),
					isVaultPath: false,
					selector: {
						exact: "hello",
						prefix: undefined,
						suffix: undefined,
					},
				});
			});

			it("should decode URL-encoded path components", () => {
				const url = externalUrl("My%20Book.epub");
				const result = parseEpubLink(url);
				expect(result).toEqual({
					epubPath: fileURLToPath(url),
					isVaultPath: false,
				});
			});

			it("round-trips reserved filename characters", () => {
				const url = externalUrl("Why%20%231%3F%20%28final%29%20%25.epub");
				expect(parseEpubLink(url)?.epubPath).toBe(fileURLToPath(url));
			});

			it("should return null for invalid URLs", () => {
				expect(parseEpubLink("file://[invalid")).toBeNull();
			});

			it("rejects hosted and UNC file URLs", () => {
				expect(parseEpubLink("file://server/share/Book.epub")).toBeNull();
				expect(parseEpubLink("file://localhost/path/Book.epub")).toBeNull();
				expect(parseEpubLink("file:////server/share/Book.epub")).toBeNull();
			});
		});

		describe("vault paths", () => {
			it("should parse simple vault path", () => {
				const result = parseEpubLink("Book.epub");
				expect(result).toEqual({
					epubPath: "Book.epub",
					isVaultPath: true,
				});
			});

			it("should parse vault path with folder", () => {
				const result = parseEpubLink("Books/My Book.epub");
				expect(result).toEqual({
					epubPath: "Books/My Book.epub",
					isVaultPath: true,
				});
			});

			it("should parse vault path with selector", () => {
				const result = parseEpubLink(
					"Book.epub#selector%28type=TextQuoteSelector,exact=test,prefix=a%20,suffix=%20b%29",
				);
				expect(result).toEqual({
					epubPath: "Book.epub",
					isVaultPath: true,
					selector: {
						exact: "test",
						prefix: "a ",
						suffix: " b",
					},
				});
			});

			it("should decode URL-encoded vault paths", () => {
				const result = parseEpubLink("Books/My%20Book.epub");
				expect(result).toEqual({
					epubPath: "Books/My Book.epub",
					isVaultPath: true,
				});
			});

			it("accepts angle-wrapped destinations and rejects malformed escapes", () => {
				expect(parseEpubLink("<Books/Why%20%231%3F%20%28final%29.epub>")?.epubPath).toBe(
					"Books/Why #1? (final).epub",
				);
				expect(parseEpubLink("Books/bad%escape.epub")).toBeNull();
			});

			it("should handle vault path with non-selector fragment", () => {
				const result = parseEpubLink("Book.epub#chapter1");
				expect(result).toEqual({
					epubPath: "Book.epub",
					isVaultPath: true,
				});
			});

			it("rejects paths that could escape the vault", () => {
				for (const path of [
					"../Book.epub",
					"Books/../Book.epub",
					"Books/%2e%2e/Book.epub",
					"./Book.epub",
					"/Book.epub",
					"C:/Book.epub",
					"Books\\Book.epub",
					"https://example.com/Book.epub",
					"Books/%00Book.epub",
				]) {
					expect(parseEpubLink(path)).toBeNull();
				}
			});
		});

		describe("non-EPUB files", () => {
			it("should return null for PDF files", () => {
				expect(parseEpubLink(externalUrl("doc.pdf"))).toBeNull();
				expect(parseEpubLink("document.pdf")).toBeNull();
			});

			it("should return null for other file types", () => {
				expect(parseEpubLink(externalUrl("doc.txt"))).toBeNull();
				expect(parseEpubLink("notes.md")).toBeNull();
			});

			it("should be case-insensitive for .epub extension", () => {
				expect(parseEpubLink("Book.EPUB")).not.toBeNull();
				expect(parseEpubLink("Book.Epub")).not.toBeNull();
			});
		});

		describe("selector parsing", () => {
			it("should include selector with all fields", () => {
				const result = parseEpubLink(
					"Book.epub#selector%28type=TextQuoteSelector,exact=main%20text,prefix=before%20,suffix=%20after%29",
				);
				expect(result?.selector).toEqual({
					exact: "main text",
					prefix: "before ",
					suffix: " after",
				});
			});

			it("should omit selector if exact is missing", () => {
				const result = parseEpubLink(
					"Book.epub#selector%28type=TextQuoteSelector,prefix=before%29",
				);
				expect(result).toEqual({
					epubPath: "Book.epub",
					isVaultPath: true,
				});
				expect(result?.selector).toBeUndefined();
			});
		});
	});
});
