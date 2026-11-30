import { describe, expect, it } from "bun:test";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import JSZip from "jszip";
import {
	parseContainerXml,
	parsePackageDocument,
	extractTextFromHtml,
	parseEpub,
	resolveArchiveHref,
} from "./epubParser";
import { createEpubSourceFromParsed } from "./epubSource";

function createDOMParser(): DOMParser {
	return new LinkedomDOMParser() as unknown as DOMParser;
}

describe("parseContainerXml", () => {
	it("extracts rootfile path with double quotes", () => {
		const xml = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
	<rootfiles>
		<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
	</rootfiles>
</container>`;
		expect(parseContainerXml(xml, createDOMParser())).toBe("OEBPS/content.opf");
	});

	it("extracts rootfile path with single quotes", () => {
		const xml = `<container><rootfiles><rootfile full-path='content.opf'/></rootfiles></container>`;
		expect(parseContainerXml(xml, createDOMParser())).toBe("content.opf");
	});

	it("throws on missing rootfile", () => {
		const xml = `<container><rootfiles></rootfiles></container>`;
		expect(() => parseContainerXml(xml, createDOMParser())).toThrow("missing rootfile");
	});

	it("ignores comments and prefers the package-media-type rootfile", () => {
		const xml = `<container xmlns:c="urn:oasis:names:tc:opendocument:xmlns:container">
			<!-- full-path="fake.opf" -->
			<c:rootfiles>
				<c:rootfile full-path="alternate.xml" media-type="application/xml"/>
				<c:rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/>
			</c:rootfiles>
		</container>`;
		expect(parseContainerXml(xml, createDOMParser())).toBe("OPS/package.opf");
	});
});

describe("resolveArchiveHref", () => {
	it("normalizes parent segments, encoding, queries, and fragments", () => {
		expect(
			resolveArchiveHref("OPS/Package/content.opf", "../Text/chapter%201.xhtml?mode=1#part"),
		).toBe("OPS/Text/chapter 1.xhtml");
	});

	it("rejects paths outside the archive and absolute URLs", () => {
		expect(resolveArchiveHref("content.opf", "../chapter.xhtml")).toBeNull();
		expect(
			resolveArchiveHref("OPS/content.opf", "https://example.com/chapter.xhtml"),
		).toBeNull();
		expect(resolveArchiveHref("OPS/content.opf", "bad%escape.xhtml")).toBeNull();
	});
});

describe("parsePackageDocument", () => {
	const domParser = createDOMParser();

	it("extracts manifest and spine entries from an EPUB 3 package", () => {
		const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" xmlns:opf="http://www.idpf.org/2007/opf">
	<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
		<dc:title>Test Book</dc:title>
		<dc:creator>Test Author</dc:creator>
		<dc:identifier opf:scheme="ISBN">978-1234567890</dc:identifier>
		<dc:language>en</dc:language>
	</metadata>
	<manifest>
		<item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
		<item id="chapter2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
	</manifest>
	<spine>
		<itemref idref="chapter1"/>
		<itemref idref="chapter2"/>
	</spine>
</package>`;

		const result = parsePackageDocument(opf, domParser);

		expect(result.manifest.size).toBe(2);
		expect(result.manifest.get("chapter1")).toEqual({
			href: "chapter1.xhtml",
			mediaType: "application/xhtml+xml",
			properties: [],
			guideTypes: [],
		});
		expect(result.spine).toEqual([
			{ idref: "chapter1", linear: true },
			{ idref: "chapter2", linear: true },
		]);
	});

	it("preserves manifest properties and spine linear values", () => {
		const opf = `<package>
			<metadata></metadata>
			<manifest>
				<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav scripted"/>
				<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
			</manifest>
			<spine>
				<itemref idref="nav"/>
				<itemref idref="notes" linear="no"/>
			</spine>
		</package>`;

		const result = parsePackageDocument(opf, domParser);

		expect(result.manifest.get("nav")?.properties).toEqual(["nav", "scripted"]);
		expect(result.spine).toEqual([
			{ idref: "nav", linear: true },
			{ idref: "notes", linear: false },
		]);
	});

	it("parses namespace-prefixed manifest and spine elements", () => {
		const opf = `<opf:package xmlns:opf="http://www.idpf.org/2007/opf">
			<opf:manifest>
				<opf:item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
			</opf:manifest>
			<opf:spine><opf:itemref idref="chapter"/></opf:spine>
		</opf:package>`;

		const result = parsePackageDocument(opf, domParser);
		expect(result.manifest.get("chapter")?.href).toBe("chapter.xhtml");
		expect(result.spine).toEqual([{ idref: "chapter", linear: true }]);
	});

	it("maps whole-resource EPUB 2 guide metadata without overclaiming fragment targets", () => {
		const opf = `<package>
			<manifest>
				<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
				<item id="mixed" href="mixed.xhtml" media-type="application/xhtml+xml"/>
			</manifest>
			<spine><itemref idref="notes"/><itemref idref="mixed"/></spine>
			<guide>
				<reference type="notes" href="notes.xhtml"/>
				<reference type="notes" href="mixed.xhtml#endnotes"/>
			</guide>
		</package>`;

		const result = parsePackageDocument(opf, domParser);
		expect(result.manifest.get("notes")?.guideTypes).toEqual(["notes"]);
		expect(result.manifest.get("mixed")?.guideTypes).toEqual([]);
	});
});

describe("extractTextFromHtml", () => {
	const domParser = createDOMParser();

	it("extracts text content from HTML", () => {
		const html = `<!DOCTYPE html>
<html>
<head><title>Test</title><style>body { color: red; }</style></head>
<body>
<h1>Chapter One</h1>
<p>This is the first paragraph.</p>
<p>This is the second paragraph.</p>
</body>
</html>`;

		const text = extractTextFromHtml(html, domParser);
		expect(text).toContain("Chapter One");
		expect(text).toContain("This is the first paragraph.");
		expect(text).toContain("This is the second paragraph.");
		// Should not contain style content
		expect(text).not.toContain("color: red");
	});

	it("removes script elements", () => {
		const html = `<body><p>Hello</p><script>alert('bad')</script><p>World</p></body>`;
		const text = extractTextFromHtml(html, domParser);
		expect(text).toContain("Hello");
		expect(text).toContain("World");
		expect(text).not.toContain("alert");
	});

	it("normalizes whitespace", () => {
		const html = `<body><p>Hello     World</p></body>`;
		const text = extractTextFromHtml(html, domParser);
		expect(text).toBe("Hello World");
	});

	it("reflows XHTML source wrapping while preserving paragraph breaks", () => {
		const html = [
			"<body>",
			"<p>This sentence is wrapped in the XHTML source after a few words,",
			"",
			"but it is one continuous paragraph.</p>",
			"<p>This is a second paragraph.</p>",
			"</body>",
		].join("\r\n");
		const text = extractTextFromHtml(html, domParser);

		expect(text).toBe(
			"This sentence is wrapped in the XHTML source after a few words, but it is one continuous paragraph.\n\nThis is a second paragraph.",
		);
	});

	it("preserves explicit line breaks", () => {
		const html = `<body><p>First line<br/>Second line</p><p>Next paragraph</p></body>`;

		expect(extractTextFromHtml(html, domParser)).toBe(
			"First line\nSecond line\n\nNext paragraph",
		);
	});

	it("handles namespace-prefixed XHTML body and block elements", () => {
		const html = `<?xml version="1.0"?>
			<xhtml:html xmlns:xhtml="http://www.w3.org/1999/xhtml">
				<xhtml:head><xhtml:title>Document title</xhtml:title></xhtml:head>
				<xhtml:body>
					<xhtml:p>First paragraph.</xhtml:p>
					<xhtml:p>Second line.<xhtml:br/>Still second paragraph.</xhtml:p>
				</xhtml:body>
			</xhtml:html>`;

		expect(extractTextFromHtml(html, domParser)).toBe(
			"First paragraph.\n\nSecond line.\nStill second paragraph.",
		);
	});

	it("separates text on both sides of block elements", () => {
		const html = `<body>head<p>paragraph</p>tail<section>one</section><section>two</section>end</body>`;

		expect(extractTextFromHtml(html, domParser)).toBe(
			"head\n\nparagraph\n\ntail\n\none\n\ntwo\n\nend",
		);
	});

	it("preserves whitespace in preformatted and xml:space content", () => {
		const html = `<body><pre>First line
  indented line</pre><p xml:space="preserve">Second line
  indented again</p></body>`;

		expect(extractTextFromHtml(html, domParser)).toBe(
			"First line\n  indented line\n\nSecond line\n  indented again",
		);
	});

	it("rejects pathologically deep XHTML", () => {
		const nested = `${"<div>".repeat(258)}text${"</div>".repeat(258)}`;
		expect(() => extractTextFromHtml(`<body>${nested}</body>`, domParser)).toThrow(
			"nesting-depth",
		);
	});
});

async function createSemanticTestEpub(): Promise<ArrayBuffer> {
	const zip = new JSZip();
	zip.file(
		"META-INF/container.xml",
		`<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>`,
	);
	zip.file(
		"OPS/content.opf",
		`<package>
			<metadata><title>Semantic Test</title><creator>Test Author</creator></metadata>
			<manifest>
				<item id="main" href="main.xhtml" media-type="application/xhtml+xml"/>
				<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
				<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
			</manifest>
			<spine>
				<itemref idref="main"/>
				<itemref idref="nav"/>
				<itemref idref="notes" linear="no"/>
			</spine>
		</package>`,
	);
	zip.file(
		"OPS/main.xhtml",
		`<html xmlns:epub="http://www.idpf.org/2007/ops"><body epub:type="bodymatter">
			<p>Main before
				<a epub:type="noteref" role="doc-noteref">1</a>
				after.</p>
			<section epub:type="rearnotes" role="doc-endnotes"><p>Nested note text.</p></section>
			<nav epub:type="toc" role="doc-toc"><p>Embedded contents.</p></nav>
			<p><span epub:type="pagebreak" role="doc-pagebreak"/>Main ending.</p>
		</body></html>`,
	);
	zip.file(
		"OPS/nav.xhtml",
		`<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc" role="doc-toc"><p>Contents should not be searchable.</p></nav></body></html>`,
	);
	zip.file(
		"OPS/notes.xhtml",
		`<html xmlns:epub="http://www.idpf.org/2007/ops"><body epub:type="backmatter"><section epub:type="rearnotes" role="doc-endnotes"><p>Endnote quotation.</p></section></body></html>`,
	);
	return zip.generateAsync({ type: "arraybuffer" });
}

describe("parseEpub structural semantics", () => {
	const domParser = createDOMParser();

	it("classifies a complete EPUB 2 guide notes document as ancillary", async () => {
		const zip = new JSZip();
		zip.file(
			"META-INF/container.xml",
			`<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>`,
		);
		zip.file(
			"OPS/content.opf",
			`<package>
				<manifest><item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest>
				<spine><itemref idref="notes"/></spine>
				<guide><reference type="notes" href="notes.xhtml"/></guide>
			</package>`,
		);
		zip.file("OPS/notes.xhtml", "<html><body><p>Legacy endnote quotation.</p></body></html>");

		const result = await parseEpub(await zip.generateAsync({ type: "arraybuffer" }), domParser);
		const source = createEpubSourceFromParsed("legacy.epub", result, "vault");
		expect(result.spine[0]?.semantics).toMatchObject({
			category: "backmatter",
			epubTypes: ["guide:notes"],
		});
		expect(result.semanticRanges[0]?.category).toBe("backmatter");
		expect(source.segments?.[0]?.contentKind).toBe("ancillary");
	});

	it("skips the manifest navigation document", async () => {
		const result = await parseEpub(await createSemanticTestEpub(), domParser);

		expect(result.fullText).not.toContain("Contents should not be searchable");
		expect(result.spine).toHaveLength(2);
	});

	it("maps body, nested note, noteref, and endnote semantics to exact offsets", async () => {
		const result = await parseEpub(await createSemanticTestEpub(), domParser);
		const main = result.spine[0];
		const notes = result.spine[1];
		expect(main).toBeDefined();
		expect(notes).toBeDefined();
		if (!main || !notes) throw new Error("Expected main and notes spine items");

		expect(main.semantics.category).toBe("bodymatter");
		expect(notes.semantics.category).toBe("backmatter");
		expect(notes.semantics.epubTypes).toContain("rearnotes");
		expect(notes.semantics.roles).toContain("doc-endnotes");
		expect(notes.linear).toBe(false);

		expect(result.fullText.slice(main.textOffset, main.textOffset + main.textLength)).toContain(
			"Main before 1 after.",
		);
		expect(result.fullText.slice(notes.textOffset, notes.textOffset + notes.textLength)).toBe(
			"Endnote quotation.",
		);
		expect(notes.textOffset).toBe(main.textOffset + main.textLength + 2);

		const categoryAt = (position: number): string | undefined =>
			result.semanticRanges.find(
				(range) => range.startPosition <= position && position < range.endPosition,
			)?.category;
		const semanticsAt = (position: number) =>
			result.semanticRanges.find(
				(range) => range.startPosition <= position && position < range.endPosition,
			);
		const bodyPosition = result.fullText.indexOf("Main before");
		const noterefPosition = result.fullText.indexOf("1 after");
		const nestedNotePosition = result.fullText.indexOf("Nested note text");
		const embeddedNavigationPosition = result.fullText.indexOf("Embedded contents");
		const endingPosition = result.fullText.indexOf("Main ending");
		const endnotePosition = result.fullText.indexOf("Endnote quotation");
		expect(categoryAt(bodyPosition)).toBe("bodymatter");
		expect(categoryAt(noterefPosition)).toBe("backmatter");
		const noterefSemantics = semanticsAt(noterefPosition);
		expect(
			result.fullText.slice(noterefSemantics?.startPosition, noterefSemantics?.endPosition),
		).toBe("1");
		expect(categoryAt(nestedNotePosition)).toBe("backmatter");
		expect(categoryAt(embeddedNavigationPosition)).toBe("navigation");
		expect(categoryAt(endingPosition)).toBe("bodymatter");
		expect(semanticsAt(endingPosition)?.epubTypes).not.toContain("pagebreak");
		expect(semanticsAt(endingPosition)?.roles).not.toContain("doc-pagebreak");
		expect(categoryAt(endnotePosition)).toBe("backmatter");

		const mainRanges = result.semanticRanges.filter(
			(range) =>
				range.startPosition >= main.textOffset &&
				range.endPosition <= main.textOffset + main.textLength,
		);
		expect(mainRanges[0]?.startPosition).toBe(main.textOffset);
		for (let i = 1; i < mainRanges.length; i++) {
			expect(mainRanges[i]?.startPosition).toBe(mainRanges[i - 1]?.endPosition);
		}
		expect(mainRanges.at(-1)?.endPosition).toBe(main.textOffset + main.textLength);

		const source = createEpubSourceFromParsed("semantic-test.epub", result, "vault");
		expect(
			source.semanticRanges?.find(
				(range) =>
					range.startOffset <= embeddedNavigationPosition &&
					embeddedNavigationPosition < range.endOffset,
			),
		).toMatchObject({ contentKind: "navigation", ignoreForMatching: true });
	});
});
