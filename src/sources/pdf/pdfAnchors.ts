import {
	createTextQuoteIndex,
	candidateTextQuoteMatches,
	TextQuoteAnchorBudgetExceededError,
	type TextQuoteIndex,
} from "../../utils/fuzzyTextQuoteAnchor";
import type { TextQuoteSelectorFragment } from "../../utils/epubLinkParser";
import { isSupportedPdfSelector, type PdfSelection } from "../../utils/pdfLinkParser";
import type { ParsedPdf } from "./pdfParser";
import type { PdfTextSpan } from "./pdfText";

/** One original PDF.js text item's UTF-16 range; never includes another column. */
export interface PdfTextRange {
	pageNumber: number;
	itemIndex: number;
	startOffset: number;
	endOffset: number;
}

export interface PdfAnchorIndex {
	readonly parsed: ParsedPdf;
	readonly textIndex: TextQuoteIndex;
}

interface PdfAnchorMatch {
	start: number;
	end: number;
	ranges: PdfTextRange[];
	errors: number;
}

export type PdfAnchorResolution =
	| ({ status: "resolved" } & PdfAnchorMatch)
	| { status: "ambiguous"; firstMatch: PdfAnchorMatch }
	| { status: "missing" | "limited" };

/** Build once per parsed file revision, not once per highlight repaint. */
export function createPdfAnchorIndex(parsed: ParsedPdf): PdfAnchorIndex {
	return { parsed, textIndex: createTextQuoteIndex(parsed.text) };
}

function originalOffset(span: PdfTextSpan, position: number, end: boolean): number {
	if (span.end - span.start === span.sourceEnd - span.sourceStart) {
		return (
			span.sourceStart + Math.max(0, Math.min(span.end - span.start, position - span.start))
		);
	}
	// An expanded ligature must select the whole original glyph, never part of
	// the next glyph. All offsets address PDF.js's unnormalized UTF-16 strings.
	return end ? span.sourceEnd : span.sourceStart;
}

function appendRange(ranges: PdfTextRange[], range: PdfTextRange): void {
	if (range.endOffset <= range.startOffset) return;
	const last = ranges.at(-1);
	if (
		last &&
		last.pageNumber === range.pageNumber &&
		last.itemIndex === range.itemIndex &&
		range.startOffset >= last.startOffset &&
		range.startOffset <= last.endOffset
	) {
		last.endOffset = Math.max(last.endOffset, range.endOffset);
	} else {
		ranges.push(range);
	}
}

/** Project a cleaned passage into only its original, possibly disjoint glyph ranges. */
export function mapPdfTextRange(parsed: ParsedPdf, start: number, end: number): PdfTextRange[] {
	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(end) ||
		start < 0 ||
		end <= start ||
		end > parsed.text.length
	)
		return [];
	const ranges: PdfTextRange[] = [];
	for (const span of parsed.spans) {
		if (span.end <= start || span.start >= end) continue;
		appendRange(ranges, {
			pageNumber: span.pageNumber,
			itemIndex: span.itemIndex,
			startOffset: originalOffset(span, Math.max(start, span.start), false),
			endOffset: originalOffset(span, Math.min(end, span.end), true),
		});
	}
	return ranges;
}

/** Keep old page/selection citations usable without treating positions as new anchors. */
export function legacyPdfSelectionRanges(
	parsed: ParsedPdf,
	pageNumber: number,
	selection: PdfSelection,
): PdfTextRange[] {
	const [startItem, startOffset, endItem, endOffset] = selection;
	if (
		!Number.isSafeInteger(pageNumber) ||
		pageNumber < 1 ||
		selection.some((n) => !Number.isSafeInteger(n) || n < 0) ||
		endItem < startItem ||
		(endItem === startItem && endOffset <= startOffset)
	)
		return [];
	const ranges: PdfTextRange[] = [];
	for (const span of parsed.spans) {
		if (
			span.pageNumber !== pageNumber ||
			span.itemIndex < startItem ||
			span.itemIndex > endItem
		)
			continue;
		appendRange(ranges, {
			pageNumber,
			itemIndex: span.itemIndex,
			startOffset:
				span.itemIndex === startItem
					? Math.max(span.sourceStart, startOffset)
					: span.sourceStart,
			endOffset:
				span.itemIndex === endItem ? Math.min(span.sourceEnd, endOffset) : span.sourceEnd,
		});
	}
	return ranges;
}

/** Preserve ties, but retain the first candidate for explicit click navigation. */
export function resolvePdfSelector(
	index: PdfAnchorIndex,
	selector: TextQuoteSelectorFragment,
): PdfAnchorResolution {
	if (!isSupportedPdfSelector(selector)) return { status: "limited" };
	try {
		const matches = candidateTextQuoteMatches(index.textIndex, selector);
		if (!matches.length) return { status: "missing" };
		// Document order, not the page hint or fuzzy-search result ordering.
		const { start, end, errors } = matches.reduce((first, match) =>
			match.start < first.start ? match : first,
		);
		const ranges = mapPdfTextRange(index.parsed, start, end);
		if (!ranges.length) return { status: "missing" };
		const match = { start, end, ranges, errors };
		return matches.length > 1
			? { status: "ambiguous", firstMatch: match }
			: { status: "resolved", ...match };
	} catch (error) {
		if (error instanceof TextQuoteAnchorBudgetExceededError) return { status: "limited" };
		throw error;
	}
}
