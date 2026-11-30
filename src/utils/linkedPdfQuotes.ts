import { blockquoteLinkDestinations } from "./linkedEpubQuotes";
import { parsePdfLink, type ParsedPdfLink } from "./pdfLinkParser";

/** Bound companion-note work independently of document size. */
export const MAX_LINKED_PDF_QUOTES = 100;

export function pdfLinkKey(link: ParsedPdfLink): string {
	return link.selector
		? JSON.stringify([
				link.selector.exact,
				link.selector.prefix ?? "",
				link.selector.suffix ?? "",
			])
		: JSON.stringify([link.page, link.selection]);
}

export function collectLinkedPdfQuotes(
	markdown: string,
	filePath: string,
	resolvePath: (link: ParsedPdfLink) => string | null,
): { links: ParsedPdfLink[]; truncated: boolean } {
	const links = new Map<string, ParsedPdfLink>();
	for (const destination of blockquoteLinkDestinations(markdown)) {
		const link = parsePdfLink(destination);
		if (!link?.isVaultPath || (!link.selector && !link.selection)) continue;
		if (resolvePath(link) !== filePath) continue;
		const key = pdfLinkKey(link);
		if (links.has(key)) continue;
		if (links.size === MAX_LINKED_PDF_QUOTES)
			return { links: [...links.values()], truncated: true };
		links.set(key, link);
	}
	return { links: [...links.values()], truncated: false };
}
