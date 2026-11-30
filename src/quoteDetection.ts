import type { QuoteParagraph, ExpansionMode } from "./types";
import { closesFence, openingFence, type MarkdownFence } from "./utils/markdownFence";

interface OffsetRange {
	start: number;
	end: number;
}

const DISPLAY_MATH_END = /(?:^|[^\\])(?:\\\\)*\$\$/;
const HTML_BLOCK_TAG =
	/^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\t />]|$)/i;
const HTML_STANDALONE_TAG =
	/^ {0,3}<\/?[A-Za-z][\w-]*(?:[\t ]+[\w:-]+(?:[\t ]*=[\t ]*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*[\t ]*\/?>[\t ]*$/;

/** Match literal blocks and their terminators. Ordinary HTML blocks end at a blank line. */
function openingLiteralBlock(line: string): { openingLength: number; close: RegExp | null } | null {
	const math = /^ {0,3}\$\$/.exec(line);
	if (math) return { openingLength: math[0].length, close: DISPLAY_MATH_END };

	const rawHtml = /^ {0,3}<(pre|script|style|textarea)(?=[\t />]|$)/i.exec(line);
	if (rawHtml) {
		return {
			openingLength: rawHtml[0].length,
			close: new RegExp("</" + rawHtml[1] + "\\s*>", "i"),
		};
	}
	const htmlData = /^ {0,3}(<!\[CDATA\[|<\?|<![A-Z])/.exec(line);
	if (htmlData) {
		const marker = htmlData[1];
		const close = marker === "<![CDATA[" ? /\]\]>/ : marker === "<?" ? /\?>/ : />/;
		return { openingLength: htmlData[0].length, close };
	}
	if (HTML_BLOCK_TAG.test(line) || HTML_STANDALONE_TAG.test(line)) {
		return { openingLength: 0, close: null };
	}
	return null;
}

/** Markdown regions where directive-looking text is literal rather than actionable. */
function literalMarkdownRanges(content: string): OffsetRange[] {
	const ranges: OffsetRange[] = [];
	let frontmatterStart: number | null = null;
	let fence: (MarkdownFence & { start: number }) | null = null;
	let block: { start: number; close: RegExp | null } | null = null;
	let comment: { start: number; closing: "-->" | "%%" } | null = null;
	const linePattern = /[^\n]*(?:\n|$)/g;
	let lineMatch: RegExpExecArray | null;

	while ((lineMatch = linePattern.exec(content)) !== null && lineMatch[0].length > 0) {
		const fullLine = lineMatch[0];
		const line = fullLine.replace(/\r?\n$/, "");
		const lineStart = lineMatch.index;
		const lineEnd = lineStart + fullLine.length;

		if (lineStart === 0 && /^\uFEFF?---[\t ]*$/.test(line)) {
			frontmatterStart = lineStart;
		} else if (frontmatterStart !== null) {
			if (/^(?:---|\.\.\.)[\t ]*$/.test(line)) {
				ranges.push({ start: frontmatterStart, end: lineEnd });
				frontmatterStart = null;
			}
		} else if (fence) {
			if (closesFence(line, fence)) {
				ranges.push({ start: fence.start, end: lineEnd });
				fence = null;
			}
		} else if (block) {
			if (block.close ? block.close.test(line) : !line.trim()) {
				ranges.push({ start: block.start, end: lineEnd });
				block = null;
			}
		} else {
			if (!comment) {
				const opening = openingFence(line);
				if (opening) {
					fence = { ...opening, start: lineStart };
					continue;
				}
				const literal = openingLiteralBlock(line);
				if (literal) {
					if (literal.close?.test(line.slice(literal.openingLength))) {
						ranges.push({ start: lineStart, end: lineEnd });
					} else {
						block = { start: lineStart, close: literal.close };
					}
					continue;
				}
			}
			let cursor = 0;
			while (cursor < line.length) {
				if (comment) {
					const closing = line.indexOf(comment.closing, cursor);
					if (closing < 0) break;
					cursor = closing + comment.closing.length;
					ranges.push({ start: comment.start, end: lineStart + cursor });
					comment = null;
				} else {
					const opening = /<!--|%%/.exec(line.slice(cursor));
					if (!opening) break;
					cursor += opening.index;
					comment = {
						start: lineStart + cursor,
						closing: opening[0] === "<!--" ? "-->" : "%%",
					};
					cursor += opening[0].length;
				}
			}
		}
	}

	if (frontmatterStart !== null) ranges.push({ start: frontmatterStart, end: content.length });
	if (fence) ranges.push({ start: fence.start, end: content.length });
	if (block) ranges.push({ start: block.start, end: content.length });
	if (comment) ranges.push({ start: comment.start, end: content.length });
	return ranges;
}

/** These lines begin other Markdown blocks, not dictated prose continuation. */
function startsMarkdownBlock(line: string): boolean {
	return (
		openingFence(line) !== null ||
		/^(?: {4}|\t)/.test(line) ||
		/^ {0,3}(?:#{1,6}(?:[\t ]|$)|>|(?:[-+*]|\d{1,9}[.)])(?:[\t ]|$)|<|\||\[[^\]]+\]:)/.test(
			line,
		) ||
		/^ {0,3}(?:[=-]+|(?:\*[\t ]*){3,}|(?:_[\t ]*){3,})[\t ]*$/.test(line)
	);
}

function isSetextUnderline(line: string): boolean {
	return /^ {0,3}(?:=+|-+)[\t ]*$/.test(line);
}

function isTableDelimiter(line: string): boolean {
	if (!/^ {0,3}\S/.test(line) || !line.includes("|")) return false;
	return line
		.trim()
		.replace(/^\||\|$/g, "")
		.split("|")
		.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

export function detectQuoteParagraphs(
	content: string,
	maxResults = Number.POSITIVE_INFINITY,
): QuoteParagraph[] {
	if (
		maxResults !== Number.POSITIVE_INFINITY &&
		(!Number.isInteger(maxResults) || maxResults < 1)
	) {
		throw new RangeError("maxResults must be a positive integer");
	}
	const quotes: QuoteParagraph[] = [];
	const literalRanges = literalMarkdownRanges(content);
	let literalIndex = 0;
	let pending: QuoteParagraph | undefined;
	let inTable = false;
	const finish = (): void => {
		if (pending) quotes.push(pending);
		pending = undefined;
	};
	// A directive needs prose on its own first line. Newlines must never satisfy
	// its separator and reach across an empty directive into another paragraph.
	const directive =
		/^quote(?=[\t ,:.]|$)(?:[\t ]+(paragraph)(?=[\t ,:.]|$))?[,:.]?(?:[\t ]+(\S.*))?$/i;
	const pattern = /[^\n]*(?:\n|$)/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(content)) !== null && match[0].length > 0) {
		const line = match[0].replace(/\r?\n$/, "");
		const lineEnd = match.index + line.length;
		while (literalRanges[literalIndex] && literalRanges[literalIndex]!.end <= match.index) {
			literalIndex++;
		}
		const literal = literalRanges[literalIndex];
		if (!line.trim() || (literal && literal.start < lineEnd)) {
			finish();
			inTable = false;
			if (quotes.length >= maxResults) break;
			continue;
		}
		// GFM permits body rows with fewer cells, including a row without a pipe.
		if (inTable && (line.includes("|") || !startsMarkdownBlock(line))) continue;
		inTable = false;
		const nextNewline = content.indexOf("\n", pattern.lastIndex);
		const nextLine = content
			.slice(pattern.lastIndex, nextNewline < 0 ? content.length : nextNewline)
			.replace(/\r$/, "");
		if (isSetextUnderline(nextLine)) {
			// Setext headings can span several preceding prose lines. If those
			// include a pending directive, leave the whole ambiguous region alone.
			pending = undefined;
			continue;
		}
		if (line.includes("|") && isTableDelimiter(nextLine)) {
			finish();
			if (quotes.length >= maxResults) break;
			inTable = true;
			continue;
		}
		const head = directive.exec(line);
		if (head || startsMarkdownBlock(line)) {
			finish();
			if (quotes.length >= maxResults) break;
			if (head?.[2]) {
				const expandTo: ExpansionMode = head[1] ? "paragraph" : "sentence";
				pending = {
					rawText: head[2].trim(),
					startOffset: match.index,
					endOffset: lineEnd,
					expandTo,
				};
			}
		} else if (pending) {
			pending.rawText += `\n${line.trim()}`;
			pending.endOffset = lineEnd;
		}
	}
	finish();
	return quotes;
}
