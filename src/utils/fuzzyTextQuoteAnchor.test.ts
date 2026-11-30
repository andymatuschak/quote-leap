import { describe, it, expect } from "bun:test";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import {
	anchorTextQuote,
	anchorTextQuoteToRange,
	candidateTextQuoteMatches,
	createDomTextIndex,
	createTextQuoteIndex,
	domRangeFromOffsets,
	resolveTextQuote,
	TextQuoteAnchorBudgetExceededError,
} from "./fuzzyTextQuoteAnchor";

describe("fuzzyTextQuoteAnchor", () => {
	describe("anchorTextQuote", () => {
		it("should find exact match", () => {
			const text = "The quick brown fox jumps over the lazy dog.";
			const match = anchorTextQuote(text, { exact: "quick brown fox" });

			expect(match).not.toBeNull();
			expect(match!.start).toBe(4);
			expect(match!.end).toBe(19);
			expect(match!.errors).toBe(0);
			expect(match!.score).toBe(1);
		});

		it("should find match with typography differences", () => {
			// Text with curly quote (\u2019 = ')
			const text = "The century\u2019s greatest achievement was remarkable.";
			// Selector with straight quote
			const match = anchorTextQuote(text, { exact: "century's greatest" });

			expect(match).not.toBeNull();
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("should find match with em-dash normalized to hyphen", () => {
			// \u2014 = em-dash
			const text = "The quick\u2014and brown\u2014fox jumps.";
			const match = anchorTextQuote(text, { exact: "quick-and brown-fox" });

			expect(match).not.toBeNull();
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("should find match with whitespace differences", () => {
			const text = "The quick  brown   fox jumps.";
			const match = anchorTextQuote(text, { exact: "quick brown fox" });

			expect(match).not.toBeNull();
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("should find fuzzy match with some errors", () => {
			const text = "The quick brown fox jumps over the lazy dog.";
			// "quik" instead of "quick" (1 error)
			const match = anchorTextQuote(text, { exact: "quik brown fox" });

			expect(match).not.toBeNull();
			expect(match!.errors).toBeGreaterThan(0);
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("should use prefix for disambiguation", () => {
			const text = "The fox is quick. The quick brown fox jumps.";
			const match = anchorTextQuote(text, {
				exact: "quick",
				prefix: "The ",
				suffix: " brown fox",
			});

			expect(match).not.toBeNull();
			// Should match the second "quick" (at position 22) because of context
			expect(match!.start).toBeGreaterThan(17);
		});

		it("does not silently pick the first duplicate exact occurrence", () => {
			const text = "A linked passage. Another linked passage.";
			const selector = { exact: "linked passage" };
			expect(anchorTextQuote(text, selector)).toBeNull();
			expect(resolveTextQuote(createTextQuoteIndex(text), selector)).toEqual({
				status: "ambiguous",
			});
		});

		it("retains distinct overlapping exact occurrences", () => {
			expect(anchorTextQuote("aaaa", { exact: "aaa" })).toBeNull();
		});

		it("does not count fuzzy endpoint variants as multiple occurrences", () => {
			// Deleting the final "s", substituting the following space, or inserting
			// that space before "suffix" each costs one edit at the same occurrence.
			const text = "hello world suffix";
			const result = resolveTextQuote(createTextQuoteIndex(text), { exact: "hello worlds" });
			expect(result.status).toBe("resolved");
			if (result.status !== "resolved") throw new Error("Expected a unique fuzzy occurrence");
			expect(text.slice(result.match.start, result.match.end)).toBe("hello world");
		});

		it("still detects distinct fuzzy occurrences despite their endpoint variants", () => {
			const index = createTextQuoteIndex("hello world hello world");
			expect(resolveTextQuote(index, { exact: "hello worlds" }).status).toBe("ambiguous");
			expect(candidateTextQuoteMatches(index, { exact: "hello worlds" })).toHaveLength(2);
		});

		it("uses a cached normalized index without losing original offsets", () => {
			const text = "Before  \n\tquick brown fox and a lazy dog.";
			const index = createTextQuoteIndex(text);
			for (const exact of ["quick brown fox", "lazy dog"]) {
				const result = resolveTextQuote(index, { exact });
				expect(result.status).toBe("resolved");
				if (result.status !== "resolved") throw new Error("Expected a unique occurrence");
				expect(text.slice(result.match.start, result.match.end)).toBe(exact);
			}
		});

		it("charges fuzzy work only after the exact path fails", () => {
			const index = createTextQuoteIndex("The quick brown fox jumps.");
			expect(
				resolveTextQuote(index, { exact: "quick brown fox" }, { maxMatchWork: 1 }).status,
			).toBe("resolved");
			expect(() =>
				resolveTextQuote(index, { exact: "quik brown fox" }, { maxMatchWork: 1 }),
			).toThrow(TextQuoteAnchorBudgetExceededError);
		});

		it("supports an exact-only pass without silently allowing two errors", () => {
			expect(
				anchorTextQuote(
					"The quick brown fox",
					{ exact: "quik brown fox" },
					{ maxErrorRate: 0 },
				),
			).toBeNull();
		});

		it("should return null for no match", () => {
			const text = "The quick brown fox jumps over the lazy dog.";
			const match = anchorTextQuote(text, { exact: "completely different text" });

			expect(match).toBeNull();
		});

		it("should handle empty exact text", () => {
			const text = "The quick brown fox jumps.";
			const match = anchorTextQuote(text, { exact: "" });

			expect(match).toBeNull();
		});

		it("should find matches with hint position", () => {
			const text = "The fox runs. The fox jumps. The fox sleeps.";
			const match = anchorTextQuote(text, { exact: "The fox" }, { hint: 30 });

			expect(match).not.toBeNull();
			expect(match!.start).toBe(text.lastIndexOf("The fox"));
			expect(match!.score).toBeGreaterThan(0.9);
		});

		it("should handle curly quotes to straight quotes normalization", () => {
			// Using Unicode escapes for curly quotes: \u201C = ", \u201D = "
			const text = "\u201CHello,\u201D she said, \u201Chow are you?\u201D";
			const match = anchorTextQuote(text, { exact: '"Hello," she said' });

			expect(match).not.toBeNull();
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("should handle non-breaking space normalization", () => {
			const text = "Hello\u00A0world"; // non-breaking space
			const match = anchorTextQuote(text, { exact: "Hello world" });

			expect(match).not.toBeNull();
			expect(match!.score).toBeGreaterThan(0.8);
		});

		it("maps collapsed whitespace back to original offsets", () => {
			const text = "Before  \n\tquick brown fox after";
			const match = anchorTextQuote(text, { exact: "quick brown fox" });

			expect(match?.start).toBe(text.indexOf("quick"));
			expect(match?.end).toBe(text.indexOf(" fox") + " fox".length);
		});

		it("bounds disambiguation in highly repetitive text", () => {
			expect(() =>
				anchorTextQuote("same same same", { exact: "same" }, { maxCandidates: 2 }),
			).toThrow(TextQuoteAnchorBudgetExceededError);
		});
	});

	describe("anchorTextQuoteToRange", () => {
		it("creates ranges with the root element's owner document", () => {
			const parsedDocument = new LinkedomDOMParser().parseFromString(
				"<body><p>The <em>quick brown</em> fox jumps.</p></body>",
				"text/html",
			);
			const document = parsedDocument as unknown as Document;
			let start: { node: Node; offset: number } | undefined;
			let end: { node: Node; offset: number } | undefined;
			const fakeRange = {
				setStart: (node: Node, offset: number) => {
					start = { node, offset };
				},
				setEnd: (node: Node, offset: number) => {
					end = { node, offset };
				},
			} as unknown as Range;
			document.createRange = () => fakeRange;
			const body = parsedDocument.querySelector("body") as unknown as Element | null;
			expect(body).not.toBeNull();
			if (!body) throw new Error("Expected a body element");

			const range = anchorTextQuoteToRange(body, { exact: "quick brown fox" });

			expect(range).toBe(fakeRange);
			expect(start?.node.ownerDocument).toBe(document);
			expect(start?.node.textContent).toBe("quick brown");
			expect(start?.offset).toBe(0);
			expect(end?.node.ownerDocument).toBe(document);
			expect(end?.node.textContent).toBe(" fox jumps.");
			expect(end?.offset).toBe(4);
		});

		it("reuses a DOM text index to convert known offsets without another search", () => {
			const parsedDocument = new LinkedomDOMParser().parseFromString(
				"<body><p>Alpha <em>beta</em> gamma.</p></body>",
				"text/html",
			);
			const document = parsedDocument as unknown as Document;
			let start: { node: Node; offset: number } | undefined;
			let end: { node: Node; offset: number } | undefined;
			const fakeRange = {
				setStart: (node: Node, offset: number) => {
					start = { node, offset };
				},
				setEnd: (node: Node, offset: number) => {
					end = { node, offset };
				},
			} as unknown as Range;
			document.createRange = () => fakeRange;
			const body = parsedDocument.querySelector("body") as unknown as Element;
			const index = createDomTextIndex(body);

			expect(index.text).toBe("Alpha beta gamma.");
			expect(domRangeFromOffsets(index, 6, 16)).toBe(fakeRange);
			expect(start?.node.textContent).toBe("beta");
			expect(start?.offset).toBe(0);
			expect(end?.node.textContent).toBe(" gamma.");
			expect(end?.offset).toBe(6);
		});
	});
});
