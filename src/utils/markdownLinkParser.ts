import { parseStrictTextQuoteSelector, type TextQuoteSelectorFragment } from "./epubLinkParser";
import { isSafeVaultRelativePath } from "./safeVaultPath";
import { MAX_QUOTED_PASSAGE_CHARACTERS } from "./sourceLimits";

export interface ParsedMarkdownLink {
	markdownPath: string;
	selector: TextQuoteSelectorFragment;
}

export function parseMarkdownLink(href: string): ParsedMarkdownLink | null {
	if (href.length > (MAX_QUOTED_PASSAGE_CHARACTERS + 512) * 12 + 8192) return null;
	const hash = href.indexOf("#");
	if (hash < 1) return null;
	let markdownPath: string;
	try {
		markdownPath = decodeURIComponent(href.slice(0, hash));
	} catch {
		return null;
	}
	if (!isSafeVaultRelativePath(markdownPath) || !/\.md$/i.test(markdownPath)) return null;
	const selector = parseStrictTextQuoteSelector(href.slice(hash + 1));
	if (
		!selector?.exact.trim() ||
		selector.exact.length > MAX_QUOTED_PASSAGE_CHARACTERS ||
		(selector.prefix?.length ?? 0) > 256 ||
		(selector.suffix?.length ?? 0) > 256
	)
		return null;
	return { markdownPath, selector };
}
