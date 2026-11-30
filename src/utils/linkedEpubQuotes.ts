import {
	parseEpubLink,
	type ParsedEpubLink,
	type TextQuoteSelectorFragment,
} from "./epubLinkParser";
import {
	isSupportedLinkedEpubSelector,
	MAX_LINKED_EPUB_SELECTORS,
	textQuoteSelectorKey,
} from "./linkedEpubResolution";
import { closesFence, openingFence, type MarkdownFence } from "./markdownFence";

export const LINKED_QUOTE_ANNOTATION_CLASS = "quoteleap-linked-quote";

export interface LinkedQuoteAnnotationSink {
	add(cfi: string): boolean | void;
	remove(cfi: string): boolean | void;
}

/** Normalize separators and harmless trailing slashes for path comparison. */
export function normalizeComparablePath(
	path: string,
	caseInsensitive = process.platform === "win32",
): string {
	const slashPath = path.replace(/\\/g, "/");
	const isUncPath = slashPath.startsWith("//");
	let normalized = slashPath.replace(/\/{2,}/g, "/").replace(/\/$/, "");
	if (isUncPath) normalized = `/${normalized}`;
	return caseInsensitive ? normalized.toLowerCase() : normalized;
}

/**
 * Extract Markdown link destinations, keeping balanced parentheses in legacy
 * TextQuoteSelector fragments and filenames.
 */
export interface MarkdownLinkDestination {
	value: string;
	start: number;
	end: number;
}

export function markdownLinkDestinations(line: string): MarkdownLinkDestination[] {
	const destinations: MarkdownLinkDestination[] = [];
	let searchFrom = 0;

	while (searchFrom < line.length) {
		const destinationStart = line.indexOf("](", searchFrom);
		if (destinationStart === -1) break;
		const openingBracket = line.lastIndexOf("[", destinationStart);
		const linkStart = openingBracket >= 0 ? openingBracket : destinationStart;

		let cursor = destinationStart + 2;
		while (cursor < line.length && /[\t ]/.test(line[cursor] ?? "")) cursor++;

		if (line[cursor] === "<") {
			const closingAngle = line.indexOf(">", cursor + 1);
			if (closingAngle !== -1) {
				const closingParenthesis = line.indexOf(")", closingAngle + 1);
				const linkEnd = closingParenthesis >= 0 ? closingParenthesis + 1 : closingAngle + 1;
				destinations.push({
					value: line.slice(cursor + 1, closingAngle),
					start: linkStart,
					end: linkEnd,
				});
				searchFrom = linkEnd;
				continue;
			}
		}

		const rawStart = cursor;
		let nestedParentheses = 0;
		let escaped = false;
		let foundClosingParenthesis = false;
		for (; cursor < line.length; cursor++) {
			const character = line[cursor];
			if (escaped) {
				escaped = false;
				continue;
			}
			if (character === "\\") {
				escaped = true;
				continue;
			}
			if (character === "(") {
				nestedParentheses++;
				continue;
			}
			if (character !== ")") continue;
			if (nestedParentheses > 0) {
				nestedParentheses--;
				continue;
			}

			destinations.push({
				value: line.slice(rawStart, cursor).trim(),
				start: linkStart,
				end: cursor + 1,
			});
			searchFrom = cursor + 1;
			foundClosingParenthesis = true;
			break;
		}

		if (!foundClosingParenthesis) {
			// Be forgiving of a legacy selector whose outer Markdown parenthesis was
			// lost. parseEpubLink already accepts a truncated selector fragment.
			const remainder = line.slice(rawStart).trim();
			if (remainder) {
				destinations.push({ value: remainder, start: linkStart, end: line.length });
			}
			break;
		}
	}

	return destinations;
}

/** Iterate links on blockquote lines, excluding fenced examples. */
export function* blockquoteLinkDestinations(markdown: string): Generator<string> {
	let activeFence: MarkdownFence | null = null;

	for (const line of markdown.split(/\r?\n/)) {
		const quotePrefix = line.match(/^\s{0,3}(?:>\s?)+/);
		const content = quotePrefix ? line.slice(quotePrefix[0].length) : line;

		if (activeFence) {
			if (closesFence(content, activeFence)) activeFence = null;
			continue;
		}

		const opening = openingFence(content);
		if (opening) {
			activeFence = opening;
			continue;
		}
		if (!quotePrefix) continue;

		for (const destination of markdownLinkDestinations(content)) {
			yield destination.value;
		}
	}
}

function* blockquoteEpubLinks(markdown: string): Generator<ParsedEpubLink> {
	for (const destination of blockquoteLinkDestinations(markdown)) {
		const parsed = parseEpubLink(destination);
		if (parsed?.selector) yield parsed;
	}
}

export function extractBlockquoteEpubLinks(markdown: string): ParsedEpubLink[] {
	return [...blockquoteEpubLinks(markdown)];
}

export interface LinkedEpubSelectorCollection {
	readonly selectors: TextQuoteSelectorFragment[];
	readonly truncated: boolean;
	readonly invalidCount: number;
}

/**
 * Return unique selectors in blockquotes that target the currently open EPUB.
 * The resolver canonicalizes vault-relative and absolute link paths.
 */
export function selectorsForEpub(
	markdown: string,
	epubPath: string,
	resolvePath: (link: ParsedEpubLink) => string | null | undefined = (link) => link.epubPath,
): TextQuoteSelectorFragment[] {
	return collectSelectorsForEpub(markdown, epubPath, resolvePath).selectors;
}

/** Return unique, validated selectors without allowing a note to create unbounded work. */
export function collectSelectorsForEpub(
	markdown: string,
	epubPath: string,
	resolvePath: (link: ParsedEpubLink) => string | null | undefined = (link) => link.epubPath,
	maxSelectors = MAX_LINKED_EPUB_SELECTORS,
): LinkedEpubSelectorCollection {
	if (!Number.isInteger(maxSelectors) || maxSelectors < 1) {
		throw new RangeError("maxSelectors must be a positive integer");
	}
	const targetPath = normalizeComparablePath(epubPath);
	const selectors = new Map<string, TextQuoteSelectorFragment>();
	let invalidCount = 0;
	let truncated = false;

	for (const link of blockquoteEpubLinks(markdown)) {
		const resolvedPath = resolvePath(link);
		if (
			!resolvedPath ||
			normalizeComparablePath(resolvedPath) !== targetPath ||
			!link.selector
		) {
			continue;
		}
		if (!isSupportedLinkedEpubSelector(link.selector)) {
			invalidCount++;
			continue;
		}
		const key = textQuoteSelectorKey(link.selector);
		if (selectors.has(key)) continue;
		if (selectors.size >= maxSelectors) {
			truncated = true;
			break;
		}
		selectors.set(key, link.selector);
	}

	return { selectors: [...selectors.values()], truncated, invalidCount };
}

/** Add and remove only the CFI annotations whose membership changed. */
export function reconcileLinkedQuoteAnnotations(
	sink: LinkedQuoteAnnotationSink,
	current: ReadonlySet<string>,
	desired: ReadonlySet<string>,
): Set<string> {
	const next = new Set(current);
	for (const cfi of current) {
		if (!desired.has(cfi) && sink.remove(cfi) !== false) next.delete(cfi);
	}
	for (const cfi of desired) {
		if (!next.has(cfi) && sink.add(cfi) !== false) next.add(cfi);
	}
	return next;
}
