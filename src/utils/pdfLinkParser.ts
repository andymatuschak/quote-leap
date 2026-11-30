import { fileURLToPath } from "url";
import { parseTextQuoteSelector, type TextQuoteSelectorFragment } from "./epubLinkParser";
import { isSafeVaultPdfPath } from "./safeVaultPath";
import { MAX_QUOTED_PASSAGE_CHARACTERS } from "./sourceLimits";

export type PdfSelection = readonly [number, number, number, number];

export interface ParsedPdfLink {
	pdfPath: string;
	isVaultPath: boolean;
	page?: number;
	selector?: TextQuoteSelectorFragment;
	selection?: PdfSelection;
}

const MAX_CONTEXT_CHARACTERS = 256;
// UTF-8 percent encoding can use twelve characters per original UTF-16 unit.
const MAX_PDF_LINK_CHARACTERS = (MAX_QUOTED_PASSAGE_CHARACTERS + 512) * 12 + 8_192;

export function isSupportedPdfSelector(selector: TextQuoteSelectorFragment): boolean {
	return (
		typeof selector.exact === "string" &&
		selector.exact.trim().length > 0 &&
		selector.exact.length <= MAX_QUOTED_PASSAGE_CHARACTERS &&
		(selector.prefix === undefined ||
			(typeof selector.prefix === "string" &&
				selector.prefix.length <= MAX_CONTEXT_CHARACTERS)) &&
		(selector.suffix === undefined ||
			(typeof selector.suffix === "string" &&
				selector.suffix.length <= MAX_CONTEXT_CHARACTERS))
	);
}

function integer(value: string, minimum: number): number | null {
	if (!/^\d+$/.test(value)) return null;
	const result = Number(value);
	return Number.isSafeInteger(result) && result >= minimum ? result : null;
}

function strictSelector(fragment: string): TextQuoteSelectorFragment | null {
	// EPUB accepts historically truncated selector syntax. PDF links are new, so
	// require complete delimiters and reject duplicate or unknown fields.
	const inner =
		fragment.startsWith("selector%28") && fragment.endsWith("%29")
			? fragment.slice(11, -3)
			: fragment.startsWith("selector(") && fragment.endsWith(")")
				? fragment.slice(9, -1)
				: null;
	if (inner === null) return null;
	const keys = new Set<string>();
	for (const pair of inner.split(",")) {
		const equal = pair.indexOf("=");
		if (equal < 1) return null;
		const key = pair.slice(0, equal);
		if (!["type", "exact", "prefix", "suffix"].includes(key) || keys.has(key)) return null;
		keys.add(key);
		if (key === "type" && pair.slice(equal + 1) !== "TextQuoteSelector") return null;
	}
	if (!keys.has("type")) return null;
	const parsed = parseTextQuoteSelector(fragment);
	if (!parsed || typeof parsed.exact !== "string") return null;
	const selector = { exact: parsed.exact, prefix: parsed.prefix, suffix: parsed.suffix };
	return isSupportedPdfSelector(selector) ? selector : null;
}

/** Parse Quote Leap PDF citations; malformed anchors never downgrade to a page link. */
export function parsePdfLink(input: string): ParsedPdfLink | null {
	if (input.length > MAX_PDF_LINK_CHARACTERS) return null;
	let href = input.trim();
	if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);
	let pdfPath: string;
	let fragment: string;
	const isVaultPath = !/^file:\/\//i.test(href);
	try {
		if (isVaultPath) {
			const hash = href.indexOf("#");
			pdfPath = decodeURIComponent(hash < 0 ? href : href.slice(0, hash));
			fragment = hash < 0 ? "" : href.slice(hash + 1);
			if (!isSafeVaultPdfPath(pdfPath)) return null;
		} else {
			const url = new URL(href);
			const authority = href.slice(href.indexOf("//") + 2).split("/", 1)[0];
			if (
				url.protocol !== "file:" ||
				authority ||
				url.hostname ||
				url.search ||
				url.pathname.startsWith("//")
			)
				return null;
			pdfPath = fileURLToPath(url);
			fragment = url.hash.slice(1);
			if (
				pdfPath.includes("\0") ||
				pdfPath.startsWith("\\\\") ||
				!pdfPath.toLowerCase().endsWith(".pdf")
			)
				return null;
		}
	} catch {
		return null;
	}
	const result: ParsedPdfLink = { pdfPath, isVaultPath };
	if (!fragment) return result;
	const fields = new Set<string>();
	for (const part of fragment.split("&")) {
		const key = part.startsWith("selector") ? "selector" : part.slice(0, part.indexOf("="));
		if (fields.has(key)) return null;
		fields.add(key);
		if (key === "page") {
			const page = integer(part.slice(5), 1);
			if (page === null) return null;
			result.page = page;
		} else if (key === "selector") {
			const selector = strictSelector(part);
			if (!selector) return null;
			result.selector = selector;
		} else if (key === "selection") {
			const values = part
				.slice(10)
				.split(",")
				.map((value) => integer(value, 0));
			if (values.length !== 4 || values.some((value) => value === null)) return null;
			const selection = values as [number, number, number, number];
			if (
				selection[2] < selection[0] ||
				(selection[2] === selection[0] && selection[3] <= selection[1])
			)
				return null;
			result.selection = selection;
		} else {
			return null;
		}
	}
	if (result.selection && (!result.page || result.selector)) return null;
	return result;
}
