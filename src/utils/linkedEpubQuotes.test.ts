import { describe, expect, it } from "bun:test";
import {
	collectSelectorsForEpub,
	extractBlockquoteEpubLinks,
	normalizeComparablePath,
	reconcileLinkedQuoteAnnotations,
	selectorsForEpub,
} from "./linkedEpubQuotes";

const selector = (exact: string): string =>
	`selector%28type=TextQuoteSelector,exact=${encodeURIComponent(exact)}%29`;

describe("linkedEpubQuotes", () => {
	it("extracts selectors only from Markdown blockquotes", () => {
		const markdown = [
			`> Quoted text [↗](Books/My%20Book.epub#${selector("quoted text")})`,
			`Not quoted [↗](Books/My%20Book.epub#${selector("ordinary text")})`,
			`> Not an EPUB [↗](notes.md#${selector("notes")})`,
		].join("\n");

		expect(extractBlockquoteEpubLinks(markdown)).toEqual([
			{
				epubPath: "Books/My Book.epub",
				isVaultPath: true,
				selector: { exact: "quoted text", prefix: undefined, suffix: undefined },
			},
		]);
	});

	it("handles multiline blockquotes, angle destinations, and literal parentheses", () => {
		const markdown = [
			"> First line",
			"> ",
			"> Last line [source](<Book (Final).epub#selector(type=TextQuoteSelector,exact=last%20line)>)",
		].join("\n");

		expect(extractBlockquoteEpubLinks(markdown)[0]).toMatchObject({
			epubPath: "Book (Final).epub",
			selector: { exact: "last line" },
		});
	});

	it("ignores links inside fenced code and isolates malformed links", () => {
		const markdown = [
			"> ```md",
			`> [fake](Book.epub#${selector("inside code")})`,
			"> ```",
			"> [bad](Book.epub#selector%28type=TextQuoteSelector,exact=bad%ZZ%29)",
			`> [good](Book.epub#${selector("good")})`,
		].join("\n");

		expect(extractBlockquoteEpubLinks(markdown).map((link) => link.selector?.exact)).toEqual([
			"good",
		]);
	});

	it("does not close a code fence when the marker has trailing content", () => {
		const markdown = [
			"> ```md",
			"> ```not-a-close",
			`> [hidden](Book.epub#${selector("hidden")})`,
			"> ```",
			`> [visible](Book.epub#${selector("visible")})`,
		].join("\n");

		expect(extractBlockquoteEpubLinks(markdown).map((link) => link.selector?.exact)).toEqual([
			"visible",
		]);
	});

	it("requires a tilde closing fence to use the same marker and sufficient length", () => {
		const markdown = [
			"> ~~~~md",
			"> ~~~",
			`> [short](Book.epub#${selector("short")})`,
			"> ````",
			`> [wrong](Book.epub#${selector("wrong")})`,
			"> ~~~~   ",
			`> [visible](Book.epub#${selector("visible")})`,
		].join("\n");

		expect(extractBlockquoteEpubLinks(markdown).map((link) => link.selector?.exact)).toEqual([
			"visible",
		]);
	});

	it("filters to the current EPUB and deduplicates selectors", () => {
		const markdown = [
			`> [one](Book.epub#${selector("same quoted passage")})`,
			`> [duplicate](Book.epub#${selector("same quoted passage")})`,
			`> [other](Other.epub#${selector("other quoted passage")})`,
		].join("\n");

		expect(
			selectorsForEpub(markdown, "/vault/Book.epub", (link) => `/vault/${link.epubPath}`),
		).toEqual([{ exact: "same quoted passage", prefix: undefined, suffix: undefined }]);
	});

	it("validates and caps linked selectors before resolution", () => {
		const markdown = [
			`> [invalid](Book.epub#${selector("   ")})`,
			`> [one](Book.epub#${selector("selector number one")})`,
			`> [two](Book.epub#${selector("selector number two")})`,
			`> [three](Book.epub#${selector("selector number three")})`,
		].join("\n");

		const collection = collectSelectorsForEpub(
			markdown,
			"/vault/Book.epub",
			(link) => `/vault/${link.epubPath}`,
			2,
		);

		expect(collection.selectors.map((item) => item.exact)).toEqual([
			"selector number one",
			"selector number two",
		]);
		expect(collection.invalidCount).toBe(1);
		expect(collection.truncated).toBe(true);
	});

	it("normalizes Windows and repeated path separators", () => {
		expect(normalizeComparablePath("C:\\Vault\\Books//Book.epub/", false)).toBe(
			"C:/Vault/Books/Book.epub",
		);
		expect(normalizeComparablePath("C:\\VAULT\\Book.epub", true)).toBe("c:/vault/book.epub");
		expect(normalizeComparablePath("\\\\server\\share\\Book.epub", false)).toBe(
			"//server/share/Book.epub",
		);
	});

	it("reconciles annotation membership idempotently", () => {
		const added: string[] = [];
		const removed: string[] = [];
		const sink = {
			add: (cfi: string) => {
				added.push(cfi);
			},
			remove: (cfi: string) => {
				removed.push(cfi);
			},
		};

		let active = reconcileLinkedQuoteAnnotations(
			sink,
			new Set(["old", "kept"]),
			new Set(["kept", "new"]),
		);
		expect(added).toEqual(["new"]);
		expect(removed).toEqual(["old"]);

		active = reconcileLinkedQuoteAnnotations(sink, active, new Set(["kept", "new"]));
		expect(added).toEqual(["new"]);
		expect(removed).toEqual(["old"]);
		expect(active).toEqual(new Set(["kept", "new"]));
	});

	it("retains annotation state when a sink operation fails", () => {
		const active = reconcileLinkedQuoteAnnotations(
			{
				add: () => false,
				remove: () => false,
			},
			new Set(["old"]),
			new Set(["new"]),
		);

		expect(active).toEqual(new Set(["old"]));
	});
});
