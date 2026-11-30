import type { PdfTextItem } from "./pdfText";

interface PdfViewport {
	readonly width: number;
	readonly height: number;
	readonly transform: readonly number[];
}

/**
 * PDF.js text items use unrotated page coordinates; the viewport incorporates
 * CropBox offsets, page rotation and UserUnit scaling. Reconstruct prose in the
 * visible page's coordinates, with y increasing upward as the layout expects.
 * Item order and strings stay untouched so native selection offsets remain valid.
 */
export function normalizePdfItems(
	items: readonly PdfTextItem[],
	viewport: PdfViewport,
): PdfTextItem[] {
	const [a, b, c, d, e, f] = viewport.transform as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	return items.map((item) => {
		const [ia, ib, ic, id, ie, iff] = item.transform as [
			number,
			number,
			number,
			number,
			number,
			number,
		];
		const baseline = Math.hypot(ia, ib);
		const vertical = Math.hypot(ic, id);
		const widthScale = baseline
			? Math.hypot(a * ia + c * ib, b * ia + d * ib) / baseline
			: Math.hypot(a, b);
		const heightScale = vertical
			? Math.hypot(a * ic + c * id, b * ic + d * id) / vertical
			: Math.hypot(c, d);
		return {
			...item,
			transform: [
				a * ia + c * ib,
				0 - (b * ia + d * ib),
				a * ic + c * id,
				0 - (b * ic + d * id),
				a * ie + c * iff + e,
				viewport.height - (b * ie + d * iff + f),
			],
			width: item.width * widthScale,
			height: item.height * heightScale,
		};
	});
}
