import type { SourceDocument } from "../types";
import { sourceUri } from "../../utils/sourceUri";
import { parsePdf, type ParsedPdf, type PdfJsRuntime } from "./pdfParser";
import { mapPdfTextRange } from "./pdfAnchors";
import { createSelector, encodeSelector } from "../../utils/textQuoteSelector";
import { isSupportedPdfSelector } from "../../utils/pdfLinkParser";

export async function createPdfSource(
	path: string,
	data: ArrayBuffer,
	locationType: "vault" | "external",
	runtime: PdfJsRuntime,
): Promise<SourceDocument> {
	return createPdfSourceFromParsed(path, await parsePdf(data, runtime), locationType);
}

export function createPdfSourceFromParsed(
	path: string,
	parsed: ParsedPdf,
	locationType: "vault" | "external",
): SourceDocument {
	return {
		textContent: parsed.text,
		createSourceLink(startPosition, endPosition): string {
			const first = mapPdfTextRange(parsed, startPosition, endPosition)[0];
			if (!first) throw new Error("Cannot locate this quotation in the PDF");
			const selector = createSelector(
				parsed.text.slice(startPosition, endPosition),
				parsed.text.slice(Math.max(0, startPosition - 64), startPosition),
				parsed.text.slice(endPosition, endPosition + 64),
			);
			if (!isSupportedPdfSelector(selector)) {
				throw new Error(
					"This PDF quotation is too long to create a supported text selector",
				);
			}
			// The page is only a native/system-viewer fallback. Passage identity is
			// source text and context, independent of PDF.js's text-item ordering.
			const fragment = `#page=${first.pageNumber}&${encodeSelector(selector).slice(1)}`;
			return `[↗](<${sourceUri(path, locationType)}${fragment}>)`;
		},
	};
}
