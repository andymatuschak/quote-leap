import type {
	SourceContentKind,
	SourceDocument,
	SourceSemanticRange,
	SourceTextSegment,
} from "../types";
import { parseEpub, type EpubSemanticTextRange, type ParsedEpub } from "./epubParser";
import { semanticLocalName, type EpubContentCategory } from "./epubSemantics";
import { createSelector, encodeSelector } from "../../utils/textQuoteSelector";
import { sourceUri } from "../../utils/sourceUri";

/**
 * Create a SourceDocument from an EPUB file.
 *
 * @param path - The file path to the EPUB
 * @param data - The EPUB file contents as an ArrayBuffer
 * @param locationType - Whether the file is from the vault or external
 * @param domParser - Optional DOMParser instance (defaults to global DOMParser)
 */
export async function createEpubSource(
	path: string,
	data: ArrayBuffer,
	locationType: "vault" | "external",
	domParser?: DOMParser,
): Promise<SourceDocument> {
	// Use provided parser or fall back to global DOMParser
	const parser = domParser ?? new DOMParser();
	const epub = await parseEpub(data, parser);

	return createEpubSourceFromParsed(path, epub, locationType);
}

/**
 * Create a SourceDocument from an already-parsed EPUB.
 * Useful for testing or when you've already parsed the EPUB.
 */
export function createEpubSourceFromParsed(
	path: string,
	epub: ParsedEpub,
	locationType: "vault" | "external",
): SourceDocument {
	const segments: SourceTextSegment[] = epub.spine.map((item) => ({
		startOffset: item.textOffset,
		endOffset: item.textOffset + item.textLength,
		contentKind: toSourceContentKind(item.semantics.category, item.linear),
	}));
	const semanticRanges: SourceSemanticRange[] = epub.semanticRanges.map((range) => {
		return {
			startOffset: range.startPosition,
			endOffset: range.endPosition,
			contentKind: toSourceContentKind(range.category, range.linear),
			ignoreForMatching: shouldIgnoreForMatching(range),
		};
	});

	return {
		textContent: epub.fullText,
		segments,
		semanticRanges,

		createSourceLink(startPosition: number, endPosition: number): string {
			const prefix = epub.fullText.slice(Math.max(0, startPosition - 30), startPosition);
			const suffix = epub.fullText.slice(
				endPosition,
				Math.min(epub.fullText.length, endPosition + 30),
			);
			// Selectors must quote the exact extracted source, even when the displayed
			// block quote omits inline page/note markers.
			const matchedText = epub.fullText.slice(startPosition, endPosition);

			const selector = createSelector(matchedText, prefix, suffix);
			const fragment = encodeSelector(selector);
			return `[↗](<${sourceUri(path, locationType)}${fragment}>)`;
		},
	};
}

function toSourceContentKind(category: EpubContentCategory, linear: boolean): SourceContentKind {
	if (category === "navigation") return "navigation";
	// The package spine is the publication's primary reading order. An explicit
	// linear="no" marks auxiliary content even if its XHTML inherits bodymatter.
	if (!linear) return "ancillary";
	switch (category) {
		case "bodymatter":
			return "main";
		case "frontmatter":
		case "backmatter":
			return "ancillary";
		case "unknown":
			return linear ? "unknown" : "ancillary";
	}
}

function shouldIgnoreForMatching(range: EpubSemanticTextRange): boolean {
	const types = range.epubTypes.map(semanticLocalName);
	const roles = range.roles.map((role) => role.toLowerCase());
	return (
		range.category === "navigation" ||
		types.includes("noteref") ||
		types.includes("pagebreak") ||
		roles.includes("doc-noteref") ||
		roles.includes("doc-pagebreak")
	);
}
