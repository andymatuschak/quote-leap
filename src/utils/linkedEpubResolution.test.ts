import { describe, expect, it } from "bun:test";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import type { TextQuoteSelectorFragment } from "./epubLinkParser";
import {
	cacheCleanSelectorResolutions,
	isSupportedLinkedEpubSelector,
	linkedEpubContentPriority,
	LinkedEpubResolutionBudget,
	MAX_LINKED_SELECTOR_CONTEXT_CHARACTERS,
	MAX_LINKED_SELECTOR_EXACT_CHARACTERS,
	textQuoteSelectorKey,
	uniqueBestLinkedEpubCandidate,
} from "./linkedEpubResolution";

describe("linked EPUB resolution limits", () => {
	it("validates selector text and context lengths", () => {
		expect(isSupportedLinkedEpubSelector({ exact: "a linked passage" })).toBe(true);
		expect(isSupportedLinkedEpubSelector({ exact: " \n\t " })).toBe(false);
		expect(isSupportedLinkedEpubSelector({ exact: "only two" })).toBe(false);
		expect(
			isSupportedLinkedEpubSelector({
				exact: "x".repeat(MAX_LINKED_SELECTOR_EXACT_CHARACTERS + 1),
			}),
		).toBe(false);
		expect(
			isSupportedLinkedEpubSelector({
				exact: "valid",
				prefix: "x".repeat(MAX_LINKED_SELECTOR_CONTEXT_CHARACTERS + 1),
			}),
		).toBe(false);
	});

	it("enforces aggregate section-scan and matching work budgets", () => {
		const scanBudget = new LinkedEpubResolutionBudget(10, 1_000);
		expect(scanBudget.consumeSection(7)).toBe(true);
		expect(scanBudget.consumeSection(4)).toBe(false);

		const workBudget = new LinkedEpubResolutionBudget(100, 20);
		expect(workBudget.consumeMatch(10, 20)).toBe(true);
		expect(workBudget.consumeMatch(10, 20)).toBe(true);
		expect(workBudget.consumeMatch(1, 20)).toBe(false);
	});

	it("caches clean misses but leaves incomplete resolutions retryable", () => {
		const found: TextQuoteSelectorFragment = { exact: "found" };
		const missing: TextQuoteSelectorFragment = { exact: "missing" };
		const incomplete: TextQuoteSelectorFragment = { exact: "incomplete" };
		const foundKey = textQuoteSelectorKey(found);
		const missingKey = textQuoteSelectorKey(missing);
		const cache = new Map<string, string | null>();

		cacheCleanSelectorResolutions(
			cache,
			[found, missing, incomplete],
			new Map([[foundKey, "epubcfi(found)"]]),
			new Set([foundKey, missingKey]),
		);

		expect(cache.get(foundKey)).toBe("epubcfi(found)");
		expect(cache.has(missingKey)).toBe(true);
		expect(cache.get(missingKey)).toBeNull();
		expect(cache.has(textQuoteSelectorKey(incomplete))).toBe(false);
	});

	it("treats epub.js non-linear sections as ancillary", () => {
		const parsed = new LinkedomDOMParser().parseFromString(
			'<body><section epub:type="bodymatter"><p>Passage</p></section></body>',
			"text/html",
		);
		const document = parsed as unknown as Document;
		const paragraph = document.querySelector("p");
		expect(paragraph).not.toBeNull();
		const range = { commonAncestorContainer: paragraph! } as unknown as Range;

		expect(linkedEpubContentPriority(true, range)).toBe(1);
		expect(linkedEpubContentPriority(false, range)).toBe(-2);
	});

	it("refuses equally supported occurrences in distinct EPUB sections", () => {
		const candidates = [
			{ cfi: "chapter-one", score: 1, contentPriority: 1 },
			{ cfi: "chapter-two", score: 1, contentPriority: 1 },
		];
		expect(uniqueBestLinkedEpubCandidate(candidates)).toBeUndefined();
		expect(uniqueBestLinkedEpubCandidate([...candidates].reverse())).toBeUndefined();
	});

	it("prefers a sole main-body occurrence over repeated endnotes", () => {
		const body = { cfi: "body-passage", score: 1, contentPriority: 1 };
		const candidates = [
			{ cfi: "endnote-one", score: 1, contentPriority: -1 },
			body,
			{ cfi: "endnote-two", score: 1, contentPriority: -1 },
		];
		expect(uniqueBestLinkedEpubCandidate(candidates)).toBe(body);
		expect(uniqueBestLinkedEpubCandidate([...candidates].reverse())).toBe(body);
	});

	it("does not use body preference to conceal an ambiguity within the body", () => {
		expect(
			uniqueBestLinkedEpubCandidate([
				{ cfi: "body-one", score: 1, contentPriority: 1 },
				{ cfi: "body-two", score: 1, contentPriority: 1 },
				{ cfi: "endnote", score: 1, contentPriority: -1 },
			]),
		).toBeUndefined();
	});

	it("lets clearly better context distinguish two body occurrences", () => {
		const winner = { cfi: "specific-context", score: 1, contentPriority: 1 };
		expect(
			uniqueBestLinkedEpubCandidate([
				{ cfi: "wrong-context", score: 0.9, contentPriority: 1 },
				winner,
			]),
		).toBe(winner);
	});

	it("does not count duplicate representations of the same CFI as ambiguity", () => {
		const candidate = { cfi: "same-passage", score: 1, contentPriority: 1 };
		expect(uniqueBestLinkedEpubCandidate([candidate, { ...candidate }])).toEqual(candidate);
	});

	it("never caches an early winner from a budget-incomplete scan", () => {
		const selector = { exact: "the linked passage" };
		const key = textQuoteSelectorKey(selector);
		const cache = new Map<string, string | null>();
		cacheCleanSelectorResolutions(cache, [selector], new Map([[key, "early-cfi"]]), new Set());
		expect(cache.has(key)).toBe(false);
	});
});
