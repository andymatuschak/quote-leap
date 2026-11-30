import { describe, expect, it } from "bun:test";
import {
	reconstructPdfText,
	type PdfTextItem,
	type PdfTextPage,
	type PdfTextSpan,
} from "./pdfText";

function item(str: string, x = 40, y = 700, width = str.length * 5, height = 10): PdfTextItem {
	return { str, transform: [height, 0, 0, height, x, y], width, height };
}

function page(items: PdfTextItem[], pageNumber = 1): PdfTextPage {
	return { pageNumber, width: 600, height: 800, items };
}

function sourcePosition(
	spans: PdfTextSpan[],
	position: number,
): { item: number; offset: number } | undefined {
	const span = spans.find((entry) => entry.start <= position && entry.end > position);
	if (!span) return undefined;
	return {
		item: span.itemIndex,
		offset:
			span.sourceStart +
			(span.end - span.start === span.sourceEnd - span.sourceStart
				? position - span.start
				: 0),
	};
}

describe("reconstructPdfText", () => {
	it("reflows line wraps without adding paragraph breaks", () => {
		const result = reconstructPdfText([
			page([
				item("A long first line of ordinary prose", 40, 700, 250),
				item("continues naturally here.", 40, 686, 160),
			]),
		]);
		expect(result.text).toBe("A long first line of ordinary prose continues naturally here.");
		expect(result.spans).toHaveLength(2);
		expect(sourcePosition(result.spans, result.text.indexOf("continues"))).toEqual({
			item: 1,
			offset: 0,
		});
	});

	it("inserts missing word spaces but preserves font-run word boundaries", () => {
		const result = reconstructPdfText([
			page([
				item("Inter", 40, 700, 20),
				item("operability", 60, 700, 50),
				item("matters.", 113, 700, 35),
			]),
		]);
		expect(result.text).toBe("Interoperability matters.");
		expect(sourcePosition(result.spans, 16)).toBeUndefined();
	});

	it("retains explicit spaces instead of inserting duplicates", () => {
		expect(
			reconstructPdfText([page([item("Already ", 40, 700, 35), item("spaced", 80, 700, 30)])])
				.text,
		).toBe("Already spaced");
	});

	it("preserves narrow whitespace-only items as explicit word separators", () => {
		const result = reconstructPdfText([
			page([item("Hello", 40, 700, 25), item(" ", 65, 700, 1), item("world.", 66, 700, 30)]),
		]);
		expect(result.text).toBe("Hello world.");
		expect(sourcePosition(result.spans, 5)).toEqual({ item: 1, offset: 0 });
		expect(sourcePosition(result.spans, 6)).toEqual({ item: 2, offset: 0 });
	});

	it("does not let whitespace-only items create lines or obscure column gutters", () => {
		const result = reconstructPdfText([
			page([
				item(" ", 40, 750, 520),
				item("Left begins", 40, 700, 220),
				item(" ", 260, 700, 70),
				item("Right begins", 330, 700, 220),
				item("and ends.", 40, 686, 220),
				item(" ", 260, 686, 70),
				item("and ends too.", 330, 686, 220),
				item(" ", 40, 650, 520),
			]),
		]);
		expect(result.text).toBe("Left begins and ends.\n\nRight begins and ends too.");
	});

	it("preserves actual paragraph spacing", () => {
		expect(
			reconstructPdfText([
				page([
					item("First paragraph begins", 40, 700, 250),
					item("and ends here.", 40, 686, 100),
					item("Another paragraph begins", 40, 652, 250),
					item("and ends as well.", 40, 638, 110),
				]),
			]).text,
		).toBe(
			"First paragraph begins and ends here.\n\nAnother paragraph begins and ends as well.",
		);
	});

	it("recognizes first-line paragraph indentation", () => {
		expect(
			reconstructPdfText([
				page([
					item("First paragraph extends", 40, 700, 260),
					item("to this final line.", 40, 686, 140),
					item("Second paragraph extends", 52, 672, 248),
					item("to its final line.", 40, 658, 140),
				]),
			]).text,
		).toBe(
			"First paragraph extends to this final line.\n\nSecond paragraph extends to its final line.",
		);
	});

	it("preserves obvious paragraph gaps on a sparse page", () => {
		expect(
			reconstructPdfText([
				page([
					item("First paragraph.", 40, 700, 250),
					item("Second paragraph.", 40, 650, 250),
				]),
			]).text,
		).toBe("First paragraph.\n\nSecond paragraph.");
	});

	it("separates all-capital headings even when their font size matches the body", () => {
		expect(
			reconstructPdfText([
				page([
					item("ABSTRACT", 40, 700, 60),
					item("The body begins here", 40, 686, 250),
					item("and continues.", 40, 672, 130),
				]),
			]).text,
		).toBe("ABSTRACT\n\nThe body begins here and continues.");
	});

	it("reads down two columns, not across alternating rows", () => {
		const result = reconstructPdfText([
			page([
				item("Left column starts", 40, 700, 220),
				item("Right column starts", 330, 700, 220),
				item("and continues", 40, 686, 220),
				item("and continues", 330, 686, 220),
				item("until it ends.", 40, 672, 160),
				item("until its end.", 330, 672, 150),
			]),
		]);
		expect(result.text).toBe(
			"Left column starts and continues until it ends.\n\nRight column starts and continues until its end.",
		);
		expect(result.spans.map((span) => span.itemIndex)).toEqual([0, 2, 4, 1, 3, 5]);
	});

	it("places spanning titles before columns and spanning sections between bands", () => {
		const result = reconstructPdfText([
			page([
				item("A full-width title", 200, 750, 200, 16),
				item("Left top.", 40, 700, 220),
				item("Right top.", 330, 700, 220),
				item("Left again.", 40, 686, 220),
				item("Right again.", 330, 686, 220),
				item("A spanning section", 200, 640, 200, 16),
				item("Left bottom.", 40, 600, 220),
				item("Right bottom.", 330, 600, 220),
				item("Left final.", 40, 586, 220),
				item("Right final.", 330, 586, 220),
			]),
		]);
		expect(result.text.indexOf("Right again.")).toBeLessThan(
			result.text.indexOf("A spanning section"),
		);
		expect(result.text.indexOf("A spanning section")).toBeLessThan(
			result.text.indexOf("Left bottom."),
		);
		expect(result.text.startsWith("A full-width title\n\nLeft top.")).toBe(true);
	});

	it("does not invent columns from one large space", () => {
		expect(
			reconstructPdfText([
				page([
					item("One label", 40, 700, 60),
					item("One value", 400, 700, 60),
					item("Ordinary body text below.", 40, 680, 420),
				]),
			]).text.indexOf("One value"),
		).toBeLessThan(
			reconstructPdfText([
				page([
					item("One label", 40, 700, 60),
					item("One value", 400, 700, 60),
					item("Ordinary body text below.", 40, 680, 420),
				]),
			]).text.indexOf("Ordinary"),
		);
	});

	it("reflows full-width prose above a two-column section", () => {
		const result = reconstructPdfText([
			page([
				item("Practice testing benefits", 40, 750, 510),
				item("learners of different ages and abilities", 40, 736, 510),
				item("in a wide variety of contexts.", 40, 722, 340),
				item("Left introduction begins", 40, 660, 220),
				item("Right continuation", 330, 660, 220),
				item("and continues here.", 40, 646, 220),
				item("ends here.", 330, 646, 220),
			]),
		]);
		expect(result.text).toStartWith(
			"Practice testing benefits learners of different ages and abilities in a wide variety of contexts.\n\nLeft introduction",
		);
	});

	it("removes discretionary hyphens and maps both sides to their original items", () => {
		const result = reconstructPdfText([
			page([item("An electro-", 40, 700, 220), item("magnetic effect.", 40, 686, 110)]),
		]);
		expect(result.text).toBe("An electromagnetic effect.");
		expect(sourcePosition(result.spans, 9)).toEqual({ item: 0, offset: 9 });
		expect(sourcePosition(result.spans, 10)).toEqual({ item: 1, offset: 0 });
		expect(result.spans[0]!.sourceEnd).toBe(10);
	});

	it("preserves ordinary hyphens and common line-wrapped compounds", () => {
		expect(
			reconstructPdfText([
				page([
					item("Well-being and self-", 40, 700, 220),
					item("directed work.", 40, 686, 120),
				]),
			]).text,
		).toBe("Well-being and self-directed work.");
		expect(
			reconstructPdfText([
				page([item("A state-of-the-", 40, 700, 220), item("art machine.", 40, 686, 100)]),
			]).text,
		).toBe("A state-of-the-art machine.");
	});

	it("uses same-document spelling evidence before the fallback", () => {
		expect(
			reconstructPdfText([
				page([
					item("Evidence-based practice.", 40, 700, 250),
					item("More evidence-", 40, 660, 250),
					item("based practice follows.", 40, 646, 200),
				]),
			]).text,
		).toContain("More evidence-based practice");
		expect(
			reconstructPdfText([
				page([
					item("The word is crossing.", 40, 700, 250),
					item("We are cross-", 40, 660, 250),
					item("ing now.", 40, 646, 100),
				]),
			]).text,
		).toContain("We are crossing now.");
	});

	it("removes soft hyphens even inside words and joins their wrapped continuations", () => {
		const result = reconstructPdfText([
			page([
				item("Co\u00adoperate with elec\u00ad", 40, 700, 220),
				item("tricity.", 40, 686, 80),
			]),
		]);
		expect(result.text).toBe("Cooperate with electricity.");
		expect(sourcePosition(result.spans, 2)).toEqual({ item: 0, offset: 3 });
	});

	it("expands typographic ligatures without losing source offsets", () => {
		const result = reconstructPdfText([page([item("An oﬃce ﬁle.")])]);
		expect(result.text).toBe("An office file.");
		const ffi = result.spans.find((span) => span.start === 4);
		expect(ffi).toEqual({
			start: 4,
			end: 7,
			pageNumber: 1,
			itemIndex: 0,
			sourceStart: 4,
			sourceEnd: 5,
		});
		expect(sourcePosition(result.spans, 7)).toEqual({ item: 0, offset: 5 });
	});

	it("preserves original indexes including empty PDF.js items and UTF-16 offsets", () => {
		const result = reconstructPdfText([page([item(""), item("A 😀 face.")])]);
		expect(result.spans).toEqual([
			{ start: 0, end: 10, pageNumber: 1, itemIndex: 1, sourceStart: 0, sourceEnd: 10 },
		]);
	});

	it("does not retain trailing spaces or map an inserted line space", () => {
		const result = reconstructPdfText([
			page([item("Some text  ", 40, 700), item("continues.", 40, 686)]),
		]);
		expect(result.text).toBe("Some text continues.");
		expect(result.spans[0]!.sourceEnd).toBe(9);
		expect(sourcePosition(result.spans, 9)).toBeUndefined();
	});

	it("trims extraction whitespace without losing source anchors", () => {
		const result = reconstructPdfText([page([item("  A phrase  ")])]);
		expect(result.text).toBe("A phrase");
		expect(sourcePosition(result.spans, 0)).toEqual({ item: 0, offset: 2 });
		expect(sourcePosition(result.spans, 7)).toEqual({ item: 0, offset: 9 });
	});

	it("keeps large unmodified text items compact", () => {
		const str = "ordinary text ".repeat(5_000).trimEnd();
		const result = reconstructPdfText([page([item(str)])]);
		expect(result.text).toBe(str);
		expect(result.spans).toHaveLength(1);
	});

	it("removes repeated margin matter and page numbers but preserves unique edge text", () => {
		const pages = [1, 2, 3].map((number) =>
			page(
				[
					item("Running header", 40, 770, 300),
					item(`Body ${number} is here.`, 40, 700, 300),
					item(String(number + 20), 290, 30, 20),
				],
				number,
			),
		);
		pages[0]!.items = [...pages[0]!.items, item("Unique footnote.", 40, 55, 200)];
		const result = reconstructPdfText(pages);
		expect(result.text).not.toContain("Running header");
		expect(result.text).not.toContain("21");
		expect(result.text).toContain("Unique footnote.");
		expect(result.spans.every((span) => span.itemIndex !== 0 && span.itemIndex !== 2)).toBe(
			true,
		);
	});

	it("does not mistake repeated body text for running matter", () => {
		expect(
			reconstructPdfText([
				page([item("An intentional refrain.")]),
				page([item("An intentional refrain.")], 2),
			]).text,
		).toBe("An intentional refrain.\n\nAn intentional refrain.");
	});

	it("continues sentences and split words across page boundaries", () => {
		const result = reconstructPdfText([
			page([item("This sentence is inter-", 40, 100, 400)]),
			page([item("rupted by a page break.", 40, 700, 400)], 2),
		]);
		expect(result.text).toBe("This sentence is interrupted by a page break.");
		expect(result.spans[1]!.pageNumber).toBe(2);
	});

	it("handles empty pages and invalid item positions without throwing", () => {
		expect(reconstructPdfText([page([]), page([item("bad", Number.NaN)])])).toEqual({
			text: "",
			spans: [],
		});
	});

	it("all source spans are ordered and stay inside the original item", () => {
		const pages = [
			page([item("A ﬁrst elec-", 40, 700), item("trical co\u00adoperation.", 40, 686)]),
		];
		const result = reconstructPdfText(pages);
		let lastEnd = 0;
		for (const span of result.spans) {
			expect(span.start).toBeGreaterThanOrEqual(lastEnd);
			expect(span.end).toBeGreaterThan(span.start);
			expect(span.sourceEnd).toBeGreaterThan(span.sourceStart);
			expect(span.sourceEnd).toBeLessThanOrEqual(pages[0]!.items[span.itemIndex]!.str.length);
			lastEnd = span.end;
		}
	});
});
