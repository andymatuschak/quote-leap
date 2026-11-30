import { markdownLinkDestinations } from "./linkedEpubQuotes";

/**
 * Recover the original Markdown destination before parsing its path or selector.
 * Obsidian's rendered data-href has already passed through decodeURI; parsing it
 * directly would decode literal percent sequences a second time.
 */
export function sourceHrefForRenderedLink(renderedHref: string, markdown?: string): string | null {
	if (markdown === undefined) return null;
	const decodedMatches = new Set<string>();
	const exactMatches = new Set<string>();
	for (const line of markdown.split(/\r?\n/)) {
		for (const { value } of markdownLinkDestinations(line)) {
			let decoded: string;
			try {
				decoded = decodeURI(value);
			} catch {
				// A malformed escape is not a safe source of a recoverable URI.
				continue;
			}
			if (decoded === renderedHref) decodedMatches.add(value);
			if (value === renderedHref) exactMatches.add(value);
		}
	}
	const matches = decodedMatches.size ? decodedMatches : exactMatches;
	return matches.size === 1 ? matches.values().next().value! : null;
}
