/** Opt-in local corpus check. Nothing from the selected PDF is uploaded or saved. */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { parsePdf } from "../src/sources/pdf/pdfParser";
import { createPdfSourceFromParsed } from "../src/sources/pdf/pdfSource";
import { findMatches } from "../src/fuzzyMatcher";
import { formatBlockQuoteWithSource } from "../src/utils/blockQuoteFormatter";
import { readBoundedRegularFile } from "../src/utils/boundedFileRead";
import { requireSupportedSourceSize } from "../src/utils/sourceLimits";

const [path, query] = process.argv.slice(2);
if (!path) {
	console.error('Usage: bun run scripts/inspect-pdf.ts /path/to/book.pdf ["quote to find"]');
	process.exit(1);
}
const started = performance.now();
const parsed = await parsePdf(
	await readBoundedRegularFile(path, requireSupportedSourceSize),
	pdfjs,
);
const source = createPdfSourceFromParsed(path, parsed, "external");
console.error(
	`${parsed.text.length} characters, ${parsed.spans.length} mapped spans, ${Math.round(performance.now() - started)} ms`,
);
if (query) {
	const matches = findMatches(query, parsed.text);
	process.stdout.write(
		JSON.stringify(
			matches.map((match) => ({
				...match,
				blockquote: formatBlockQuoteWithSource(match, source),
			})),
			null,
			2,
		),
	);
} else {
	process.stdout.write(`${parsed.text}\n`);
}
