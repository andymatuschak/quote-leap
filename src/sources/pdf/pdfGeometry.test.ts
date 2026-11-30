import { describe, expect, test } from "bun:test";
import { normalizePdfItems } from "./pdfGeometry";
import type { PdfTextItem } from "./pdfText";

const item: PdfTextItem = {
	str: "Raw ﬁ text",
	transform: [12, 0, 0, 12, 140, 680],
	width: 72,
	height: 12,
	hasEOL: true,
};

describe("PDF viewport geometry", () => {
	test("retains normal page coordinates without mutating raw items", () => {
		const output = normalizePdfItems([item], {
			width: 612,
			height: 792,
			transform: [1, 0, 0, -1, 0, 792],
		});
		expect(output[0]).toEqual(item);
		expect(output[0]).not.toBe(item);
		expect(output[0]?.transform).not.toBe(item.transform);
	});

	test("translates CropBox origins and scales dimensions using the viewport", () => {
		const output = normalizePdfItems([item], {
			width: 1024,
			height: 1184,
			transform: [2, 0, 0, -2, -200, 1384],
		});
		expect(output[0]).toMatchObject({
			transform: [24, 0, 0, 24, 80, 1160],
			width: 144,
			height: 24,
			str: item.str,
		});
	});

	test("restores upright text on a rotated page while preserving empty item indexes", () => {
		const rotated = { ...item, transform: [0, 12, -12, 0, 112, 40] };
		const empty = { ...rotated, str: "", width: 0 };
		const output = normalizePdfItems([empty, rotated], {
			width: 792,
			height: 612,
			transform: [0, 1, 1, 0, 0, 0],
		});
		expect(output).toHaveLength(2);
		expect(output[0]?.str).toBe("");
		expect(output[1]).toMatchObject({
			transform: [12, 0, 0, 12, 40, 500],
			str: item.str,
			width: 72,
			height: 12,
		});
	});
});
