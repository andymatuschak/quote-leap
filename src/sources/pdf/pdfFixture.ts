/** Original, dependency-free PDF fixtures. No downloaded books or local files. */
export interface PdfFixtureText {
	readonly text: string;
	readonly x: number;
	readonly y: number;
	readonly size?: number;
	readonly matrix?: readonly [number, number, number, number, number, number];
}

export interface PdfFixturePage {
	readonly text: readonly PdfFixtureText[];
	readonly image?: boolean;
	readonly rotate?: number;
	readonly cropBox?: readonly [number, number, number, number];
}

function literal(text: string, unicodeCodes: ReadonlyMap<string, number>): string {
	return text.replace(/[()\\]|[^\x20-\x7e]/gu, (character) => {
		const code = unicodeCodes.get(character) ?? character.charCodeAt(0);
		return `\\${code.toString(8).padStart(3, "0")}`;
	});
}

/** Build a valid, uncompressed PDF with explicit content-stream reading order. */
export function createPdfFixture(pages: readonly PdfFixturePage[]): ArrayBuffer {
	const unicode = [
		...new Set(
			pages.flatMap((page) =>
				page.text.flatMap((item) =>
					[...item.text].filter((character) => character.charCodeAt(0) > 255),
				),
			),
		),
	];
	if (unicode.length > 32) throw new Error("Too many Unicode glyphs for a simple PDF fixture");
	const unicodeCodes = new Map(unicode.map((character, index) => [character, 128 + index]));
	const unicodeObject = 4 + pages.length * 2;
	const objects: string[] = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
		`<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding ${unicode.length ? `/ToUnicode ${unicodeObject} 0 R` : ""} >>`,
	];
	for (const page of pages) {
		const content = [
			...page.text.map(
				(item) =>
					`BT /F1 ${item.size ?? 12} Tf ${(item.matrix ?? [1, 0, 0, 1, item.x, item.y]).join(" ")} Tm (${literal(item.text, unicodeCodes)}) Tj ET`,
			),
			...(page.image
				? [
						"q 100 0 0 100 40 600 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /ASCIIHexDecode ID 336699> EI Q",
					]
				: []),
		].join("\n");
		const contentId = objects.length + 2;
		objects.push(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${page.rotate === undefined ? "" : `/Rotate ${page.rotate}`} ${page.cropBox ? `/CropBox [${page.cropBox.join(" ")}]` : ""} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
			`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		);
	}
	if (unicode.length) {
		const mappings = [...unicodeCodes]
			.map(([character, code]) => {
				const utf16 = character
					.split("")
					.map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"))
					.join("");
				return `<${code.toString(16)}> <${utf16}>`;
			})
			.join("\n");
		const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Fixture def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${unicode.length} beginbfchar\n${mappings}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
		objects.push(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
	}
	let pdf = "%PDF-1.4\n";
	const offsets = [0];
	for (const [index, object] of objects.entries()) {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
	}
	const xref = pdf.length;
	pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
	pdf += offsets
		.slice(1)
		.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
		.join("");
	pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(pdf).buffer as ArrayBuffer;
}
