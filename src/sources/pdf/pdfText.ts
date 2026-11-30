/** The geometry and source indexes come directly from PDF.js getTextContent(). */
export interface PdfTextItem {
	str: string;
	transform: number[];
	width: number;
	height: number;
	hasEOL?: boolean;
	dir?: string;
}

export interface PdfTextPage {
	pageNumber: number;
	width: number;
	height: number;
	items: readonly PdfTextItem[];
}

/** UTF-16 ranges; inserted whitespace deliberately has no source span. */
export interface PdfTextSpan {
	start: number;
	end: number;
	pageNumber: number;
	itemIndex: number;
	sourceStart: number;
	sourceEnd: number;
}

interface MappedText {
	text: string;
	spans: PdfTextSpan[];
}

interface Part extends MappedText {
	x: number;
	y: number;
	right: number;
	height: number;
	softEnd: boolean;
	whitespaceOnly: boolean;
}

interface Line extends MappedText {
	x: number;
	y: number;
	right: number;
	height: number;
	pageNumber: number;
	pageHeight: number;
	column: number;
	columnLeft: number;
	columnRight: number;
	softEnd: boolean;
}

const LIGATURES: Record<string, string> = {
	ﬀ: "ff",
	ﬁ: "fi",
	ﬂ: "fl",
	ﬃ: "ffi",
	ﬄ: "ffl",
	ﬅ: "st",
	ﬆ: "st",
};

function append(target: MappedText, source: MappedText): void {
	const offset = target.text.length;
	target.text += source.text;
	for (const span of source.spans) {
		target.spans.push({ ...span, start: span.start + offset, end: span.end + offset });
	}
}

function trimEnd(target: MappedText, length: number): void {
	target.text = target.text.slice(0, length);
	while (target.spans.length && target.spans[target.spans.length - 1]!.start >= length) {
		target.spans.pop();
	}
	const last = target.spans[target.spans.length - 1];
	if (last && last.end > length) {
		if (last.end - last.start === last.sourceEnd - last.sourceStart) {
			last.sourceEnd -= last.end - length;
		}
		last.end = length;
	}
}

function trimStart(target: MappedText): void {
	const removed = target.text.length - target.text.trimStart().length;
	if (!removed) return;
	target.text = target.text.slice(removed);
	target.spans = target.spans
		.filter((span) => span.end > removed)
		.map((span) => {
			const clipped = Math.max(0, removed - span.start);
			return {
				...span,
				start: Math.max(0, span.start - removed),
				end: span.end - removed,
				sourceStart: span.sourceStart + clipped,
			};
		});
}

function normalizeItem(item: PdfTextItem, pageNumber: number, itemIndex: number): MappedText {
	const result: MappedText = { text: "", spans: [] };
	const characters: string[] = [];
	let outputOffset = 0;
	let previousWasSpace = false;
	let sourceOffset = 0;
	for (const character of item.str) {
		const sourceStart = sourceOffset;
		sourceOffset += character.length;
		if (character === "\u00ad") continue;
		const replacement = /\s/u.test(character) ? " " : (LIGATURES[character] ?? character);
		if (replacement === " " && previousWasSpace) continue;
		previousWasSpace = replacement === " ";
		const start = outputOffset;
		characters.push(replacement);
		outputOffset += replacement.length;
		const last = result.spans[result.spans.length - 1];
		if (
			last &&
			last.end === start &&
			last.sourceEnd === sourceStart &&
			last.end - last.start === last.sourceEnd - last.sourceStart &&
			replacement.length === character.length
		) {
			last.end = outputOffset;
			last.sourceEnd = sourceOffset;
		} else {
			result.spans.push({
				start,
				end: outputOffset,
				pageNumber,
				itemIndex,
				sourceStart,
				sourceEnd: sourceOffset,
			});
		}
	}
	result.text = characters.join("");
	return result;
}

function median(values: number[]): number {
	const sorted = values.sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function makeLine(parts: Part[], page: PdfTextPage, column: number): Line {
	const visible = parts.filter((part) => !part.whitespaceOnly);
	const first = visible[0]!;
	const line: Line = {
		text: "",
		spans: [],
		x: first.x,
		y: first.y,
		right: visible.reduce((right, part) => Math.max(right, part.right), first.right),
		height: median(visible.map((part) => part.height)),
		pageNumber: page.pageNumber,
		pageHeight: page.height,
		column,
		columnLeft: first.x,
		columnRight: 0,
		softEnd: visible[visible.length - 1]!.softEnd,
	};
	let previous: Part | undefined;
	for (const part of parts) {
		if (part.whitespaceOnly && line.text.endsWith(" ")) continue;
		// Fonts often split a word into several items. A visible gap, not an item
		// boundary, is the evidence for a missing space.
		if (
			previous &&
			part.x - previous.right > Math.min(previous.height, part.height) * 0.16 &&
			!line.text.endsWith(" ") &&
			!part.text.startsWith(" ")
		) {
			line.text += " ";
		}
		append(line, part);
		previous = part;
	}
	trimEnd(line, line.text.trimEnd().length);
	trimStart(line);
	return line;
}

function pageLines(page: PdfTextPage): Line[] {
	const parts: Part[] = [];
	page.items.forEach((item, itemIndex) => {
		if (!item.str) return;
		const x = item.transform[4];
		const y = item.transform[5];
		if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
			return;
		}
		const height = Math.abs(item.height || item.transform[3] || 10);
		parts.push({
			...normalizeItem(item, page.pageNumber, itemIndex),
			x,
			y,
			right: x + Math.abs(item.width),
			height,
			softEnd: /\u00ad\s*$/u.test(item.str),
			whitespaceOnly: !item.str.trim(),
		});
	});
	parts.sort((a, b) => b.y - a.y || a.x - b.x);
	let rows: Part[][] = [];
	for (const part of parts) {
		const row = rows[rows.length - 1];
		if (row && Math.abs(row[0]!.y - part.y) <= Math.max(row[0]!.height, part.height) * 0.35) {
			row.push(part);
		} else {
			rows.push([part]);
		}
	}
	// An explicit PDF space is evidence even when narrower than our inferred
	// word-gap threshold. It must not create a line or affect column geometry.
	rows = rows.filter((row) => row.some((part) => !part.whitespaceOnly));
	for (const row of rows) row.sort((a, b) => a.x - b.x);

	// A column gutter must recur on multiple baselines. Whole-width headings
	// divide the page into bands, each read down the left and then the right.
	const gapEdges: { x: number; delta: number }[] = [];
	rows.forEach((row) => {
		const visible = row.filter((part) => !part.whitespaceOnly);
		for (let index = 1; index < visible.length; index++) {
			const left = visible[index - 1]!;
			const right = visible[index]!;
			if (
				right.x - left.right >= Math.max(left.height, right.height) * 2 &&
				left.right < page.width * 0.7 &&
				right.x > page.width * 0.3
			) {
				gapEdges.push({ x: left.right, delta: 1 }, { x: right.x, delta: -1 });
			}
		}
	});
	let gutter: number | undefined;
	let support = 1;
	let overlaps = 0;
	// Gaps from one baseline cannot overlap, so a sweep counts distinct rows
	// without a quadratic candidate-by-candidate scan on very dense pages.
	gapEdges.sort((a, b) => a.x - b.x);
	for (let index = 0; index < gapEdges.length; index++) {
		const edge = gapEdges[index]!;
		overlaps += edge.delta;
		const next = gapEdges[index + 1];
		if (next && next.x > edge.x && overlaps > support) {
			gutter = (edge.x + next.x) / 2;
			support = overlaps;
		}
	}
	if (support < Math.min(3, Math.max(2, Math.ceil(rows.length / 4)))) gutter = undefined;
	const result: Line[] = [];
	let columns: Line[][] = [[], []];
	let spanning: Line[] = [];
	const addGroup = (group: Line[]): void => {
		const left = group.reduce((value, line) => Math.min(value, line.x), Infinity);
		const right = group.reduce((value, line) => Math.max(value, line.right), -Infinity);
		for (const line of group) {
			line.columnLeft = left;
			line.columnRight = right;
			result.push(line);
		}
	};
	const flush = (): void => {
		for (const column of columns) addGroup(column);
		columns = [[], []];
	};
	for (const row of rows) {
		if (gutter === undefined) {
			columns[0]!.push(makeLine(row, page, 0));
		} else if (
			row.some((part) => !part.whitespaceOnly && part.x < gutter && part.right > gutter)
		) {
			flush();
			spanning.push(makeLine(row, page, -1));
		} else {
			addGroup(spanning);
			spanning = [];
			for (const column of [0, 1]) {
				const items = row.filter((part) => (part.x < gutter ? 0 : 1) === column);
				if (items.some((part) => !part.whitespaceOnly))
					columns[column]!.push(makeLine(items, page, column));
			}
		}
	}
	flush();
	addGroup(spanning);
	return result;
}

function withoutRunningMatter(lines: Line[], pageCount: number): Line[] {
	if (pageCount < 2) return lines;
	const occurrences = new Map<string, Set<number>>();
	function key(line: Line): string | undefined {
		const edge =
			line.y > line.pageHeight * 0.92
				? "top"
				: line.y < line.pageHeight * 0.08
					? "bottom"
					: "";
		if (!edge || line.text.length > 180) return undefined;
		return `${edge}:${line.text.trim().toLowerCase().replace(/\d+/g, "#")}`;
	}
	for (const line of lines) {
		const signature = key(line);
		if (signature === undefined) continue;
		let pages = occurrences.get(signature);
		if (!pages) occurrences.set(signature, (pages = new Set()));
		pages.add(line.pageNumber);
	}
	return lines.filter((line) => {
		const signature = key(line);
		return (
			signature === undefined ||
			(occurrences.get(signature)?.size ?? 0) < Math.max(2, Math.ceil(pageCount * 0.5))
		);
	});
}

const COMPOUND_FIRST_HALVES = new Set([
	"all",
	"cross",
	"ever",
	"ex",
	"full",
	"half",
	"ill",
	"long",
	"low",
	"much",
	"non",
	"part",
	"self",
	"short",
	"well",
]);

function keepLineEndHyphen(left: string, right: string, words: Set<string>): boolean {
	const a = left.toLowerCase();
	const b = right.toLowerCase();
	if (words.has(`${a}-${b}`)) return true;
	if (words.has(a + b)) return false;
	return a.includes("-") || COMPOUND_FIRST_HALVES.has(a);
}

function isParagraphBreak(previous: Line, next: Line, normalGap: number): boolean {
	const changedFlow = previous.pageNumber !== next.pageNumber || previous.column !== next.column;
	const fontChange =
		Math.max(previous.height, next.height) > Math.min(previous.height, next.height) * 1.2;
	if (fontChange) return true;
	const isHeading = (line: Line): boolean =>
		line.text.length < 100 && /\p{Lu}/u.test(line.text) && !/[\p{Ll}.!?;]/u.test(line.text);
	if (isHeading(previous) || isHeading(next)) return true;
	if (!changedFlow && previous.y - next.y > Math.max(normalGap * 1.45, previous.height * 1.8))
		return true;
	const indentation = next.x - next.columnLeft;
	if (indentation > next.height * 0.65 && previous.x < next.x - next.height * 0.5) return true;
	if (/^(?:[•●▪]|\d+[.)]|\[\d+\])\s/u.test(next.text.trimStart())) return true;
	const previousIsShort = previous.right < previous.columnRight - previous.height * 3;
	return (
		(previousIsShort || changedFlow) &&
		/[.!?:;][”’"')\]]?$/u.test(previous.text) &&
		/^[\p{Lu}\d]/u.test(next.text.trimStart())
	);
}

/**
 * Reconstruct ordinary horizontal prose, retaining exact PDF text-item anchors.
 * PDF has no universal reading order or paragraph model: tables, vertical text,
 * and unusually designed pages may still require selecting a smaller passage.
 */
export function reconstructPdfText(pages: readonly PdfTextPage[]): MappedText {
	const lines = withoutRunningMatter(pages.flatMap(pageLines), pages.length);
	const words = new Set<string>();
	for (const line of lines) {
		for (const word of line.text.toLowerCase().matchAll(/[\p{L}]+(?:-[\p{L}]+)*/gu))
			words.add(word[0]);
	}
	const gaps: number[] = [];
	for (let index = 1; index < lines.length; index++) {
		const previous = lines[index - 1]!;
		const next = lines[index]!;
		if (
			previous.pageNumber === next.pageNumber &&
			previous.column === next.column &&
			previous.y > next.y
		)
			gaps.push(previous.y - next.y);
	}
	// Sparse pages can contain only paragraph gaps; don't learn those as the
	// ordinary baseline distance and then merge every paragraph on the page.
	const normalGap = Math.min(median(gaps), median(lines.map((line) => line.height)) * 1.7);
	const result: MappedText = { text: "", spans: [] };
	let previous: Line | undefined;
	for (const line of lines) {
		if (previous) {
			// Require a word boundary before the candidate so a very long item
			// cannot trigger repeated backtracking from every character.
			const left = /[-‐]$/u.test(previous.text)
				? previous.text.match(/(?:^|[^\p{L}-])([\p{L}]+(?:-[\p{L}]+)*)[-‐]$/u)?.[1]
				: undefined;
			const right = line.text.trimStart().match(/^([\p{Ll}][\p{L}]*)/u)?.[1];
			if (previous.softEnd && right) {
				// A soft hyphen is explicit discretionary-break metadata.
			} else if (left && right) {
				if (!keepLineEndHyphen(left, right, words)) trimEnd(result, result.text.length - 1);
			} else {
				result.text += isParagraphBreak(previous, line, normalGap) ? "\n\n" : " ";
			}
		}
		append(result, line);
		previous = line;
	}
	return result;
}
