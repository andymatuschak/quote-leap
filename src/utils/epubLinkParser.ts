import { fileURLToPath } from "url";
import { isSafeVaultEpubPath } from "./safeVaultPath";

export interface TextQuoteSelectorFragment {
	exact: string;
	prefix?: string;
	suffix?: string;
}

export interface ParsedEpubLink {
	epubPath: string;
	selector?: TextQuoteSelectorFragment;
	isVaultPath: boolean;
}

/**
 * Parse key=value pairs from selector inner content
 */
function parseKeyValuePairs(
	inner: string,
): { exact?: string; prefix?: string; suffix?: string } | null {
	const result: { exact?: string; prefix?: string; suffix?: string } = {};

	const pairs = inner.split(",");
	for (const pair of pairs) {
		const eqIndex = pair.indexOf("=");
		if (eqIndex === -1) continue;

		const key = pair.slice(0, eqIndex);
		let value: string;
		try {
			value = decodeURIComponent(pair.slice(eqIndex + 1));
		} catch {
			return null;
		}

		if (key === "exact") result.exact = value;
		else if (key === "prefix") result.prefix = value;
		else if (key === "suffix") result.suffix = value;
	}

	return result;
}

/**
 * Parse Quote Leap's URI serialization of a W3C TextQuoteSelector
 * Format: #selector(type=TextQuoteSelector,exact=...,prefix=...,suffix=...)
 *
 * Handles multiple formats:
 * - Encoded: selector%28...%29 (new format, avoids markdown conflicts)
 * - Literal: selector(...) (backwards compatibility)
 * - Truncated: selector(... (markdown ate the closing paren)
 */
export function parseTextQuoteSelector(
	fragment: string,
): { exact?: string; prefix?: string; suffix?: string } | null {
	// Handle encoded parentheses first (new format)
	if (fragment.startsWith("selector%28")) {
		let inner: string;
		if (fragment.endsWith("%29")) {
			inner = fragment.slice("selector%28".length, -3);
		} else {
			inner = fragment.slice("selector%28".length);
		}
		return parseKeyValuePairs(inner);
	}

	// Handle literal parentheses (backwards compatibility)
	if (!fragment.startsWith("selector(")) {
		return null;
	}

	// Handle both complete selector(...) and truncated selector(... (missing closing paren)
	let inner: string;
	if (fragment.endsWith(")")) {
		inner = fragment.slice("selector(".length, -1);
	} else {
		// Markdown parser likely ate the closing ) - parse without it
		inner = fragment.slice("selector(".length);
	}

	return parseKeyValuePairs(inner);
}

export function parseStrictTextQuoteSelector(fragment: string): TextQuoteSelectorFragment | null {
	// Require complete delimiters and reject duplicate or unknown fields.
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
	return selector;
}

/**
 * Extract EPUB path and selector from a link
 * Handles:
 * - file:// URLs (absolute paths)
 * - Relative vault paths like "Book.epub" or "folder/Book.epub"
 */
export function parseEpubLink(href: string): ParsedEpubLink | null {
	href = href.trim();
	if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);

	let pathname: string;
	let fragment: string;
	let isVaultPath: boolean;

	if (/^file:\/\//i.test(href)) {
		try {
			const url = new URL(href);
			const authority = href.slice(href.indexOf("//") + 2).split("/", 1)[0];
			if (
				url.protocol !== "file:" ||
				authority ||
				url.hostname ||
				url.pathname.startsWith("//")
			) {
				return null;
			}
			pathname = fileURLToPath(url);
			if (pathname.includes("\0") || pathname.startsWith("\\\\")) return null;
			fragment = url.hash.slice(1);
		} catch {
			return null;
		}
		isVaultPath = false;
	} else {
		// Relative vault path - parse manually since it's not a valid URL
		const hashIndex = href.indexOf("#");
		try {
			if (hashIndex !== -1) {
				pathname = decodeURIComponent(href.slice(0, hashIndex));
				fragment = href.slice(hashIndex + 1);
			} else {
				pathname = decodeURIComponent(href);
				fragment = "";
			}
		} catch {
			return null;
		}
		isVaultPath = true;
		if (!isSafeVaultEpubPath(pathname)) return null;
	}

	// Must be an EPUB
	if (!pathname.toLowerCase().endsWith(".epub")) {
		return null;
	}

	if (!fragment) {
		return {
			epubPath: pathname,
			isVaultPath,
		};
	}

	const selector = parseTextQuoteSelector(fragment);

	if (!selector?.exact) {
		return {
			epubPath: pathname,
			isVaultPath,
		};
	}

	return {
		epubPath: pathname,
		isVaultPath,
		selector: {
			exact: selector.exact,
			prefix: selector.prefix,
			suffix: selector.suffix,
		},
	};
}
