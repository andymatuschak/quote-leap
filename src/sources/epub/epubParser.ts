import { posix } from "path";
import {
	classifyEpubSemantics,
	type EpubContentCategory,
	type EpubContentSemantics,
} from "./epubSemantics";
import {
	childElementsByLocalName,
	elementLocalName,
	findElementByLocalName,
	findElementsByLocalName,
} from "../../utils/xml";
import {
	loadValidatedEpubArchive,
	MAX_EPUB_TEXT_ENTRY_BYTES,
	MAX_EXTRACTED_EPUB_CHARACTERS,
	readBoundedEpubText,
} from "../../utils/epubArchiveLimits";

/** A manifest item from the OPF package document. */
export interface EpubManifestItem {
	href: string;
	mediaType: string;
	/** Whitespace-separated values from the manifest item's `properties` attribute. */
	properties: string[];
	/** EPUB 2 guide types that identify this complete resource. */
	guideTypes: string[];
}

/** A reference in the package spine, including its primary/auxiliary status. */
export interface EpubPackageSpineItem {
	idref: string;
	/** `true` unless the itemref explicitly has `linear="no"`. */
	linear: boolean;
}

/**
 * A single item in the EPUB spine (reading order).
 */
interface EpubSpineItem {
	/** Character offset where this spine item starts in the full text */
	textOffset: number;
	/** Length of the text content from this spine item */
	textLength: number;
	/** Whether the package declares this item part of the primary reading order. */
	linear: boolean;
	/** Whole-document semantics; nested exceptions are represented in `semanticRanges`. */
	semantics: EpubContentSemantics;
}

/**
 * A half-open range in `ParsedEpub.fullText` with uniform EPUB semantics.
 */
export interface EpubSemanticTextRange extends EpubContentSemantics {
	startPosition: number;
	endPosition: number;
	linear: boolean;
}

/**
 * Result of parsing an EPUB file.
 */
export interface ParsedEpub {
	spine: EpubSpineItem[];
	/** Structural classifications mapped to exact offsets in `fullText`. */
	semanticRanges: EpubSemanticTextRange[];
	/** Full text content with all HTML stripped, chapters separated by newlines */
	fullText: string;
}

/**
 * Parse the container.xml to find the rootfile path.
 */
export function parseContainerXml(xml: string, domParser: DOMParser): string {
	const doc = domParser.parseFromString(xml, "application/xml");
	if (findElementByLocalName(doc, "parsererror")) {
		throw new Error("Invalid container.xml: malformed XML");
	}
	const rootfiles = findElementsByLocalName(doc, "rootfile");
	const packageRootfile =
		rootfiles.find(
			(rootfile) =>
				rootfile.getAttribute("media-type")?.toLowerCase() ===
				"application/oebps-package+xml",
		) ?? rootfiles[0];
	const path = packageRootfile?.getAttribute("full-path");
	if (!path) {
		throw new Error("Invalid container.xml: missing rootfile full-path attribute");
	}
	return path;
}

/** Resolve an OPF href to a normalized path inside the EPUB archive. */
export function resolveArchiveHref(packagePath: string, href: string): string | null {
	const encodedPath = href.split(/[?#]/, 1)[0];
	if (!encodedPath || encodedPath.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(encodedPath)) {
		return null;
	}

	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(encodedPath);
	} catch {
		return null;
	}

	const resolved = posix.normalize(posix.join(posix.dirname(packagePath), decodedPath));
	if (resolved === ".." || resolved.startsWith("../") || resolved.startsWith("/")) return null;
	return resolved;
}

function splitSpaceSeparatedTokens(value: string | null): string[] {
	if (!value) return [];
	return Array.from(new Set(value.trim().split(/\s+/).filter(Boolean)));
}

function wholeResourceHref(href: string): string | null {
	if (!href || href.includes("#")) return null;
	const encodedPath = href.split("?", 1)[0];
	if (!encodedPath) return null;
	try {
		return posix.normalize(decodeURIComponent(encodedPath));
	} catch {
		return null;
	}
}

/**
 * Parse the OPF package document to extract its manifest and spine.
 */
export function parsePackageDocument(
	opf: string,
	domParser: DOMParser,
): {
	manifest: Map<string, EpubManifestItem>;
	spine: EpubPackageSpineItem[];
} {
	const doc = domParser.parseFromString(opf, "application/xml");

	// Check for parsing errors
	const parserError = findElementByLocalName(doc, "parsererror");
	if (parserError) {
		throw new Error(`Invalid OPF document: ${parserError.textContent}`);
	}

	// Build manifest map
	const manifest = new Map<string, EpubManifestItem>();
	const manifestElement = findElementByLocalName(doc, "manifest");
	for (const item of manifestElement ? childElementsByLocalName(manifestElement, "item") : []) {
		const id = item.getAttribute("id") ?? "";
		const href = item.getAttribute("href") ?? "";
		const mediaType = item.getAttribute("media-type") ?? "";
		const properties = splitSpaceSeparatedTokens(item.getAttribute("properties"));
		if (id && href) {
			manifest.set(id, { href, mediaType, properties, guideTypes: [] });
		}
	}

	// EPUB 2's guide is deprecated in EPUB 3, but it remains the only structural
	// metadata in many older books. A fragment identifies only part of a resource,
	// so apply guide semantics only when the reference names the whole document.
	const manifestIdsByHref = new Map<string, string[]>();
	for (const [id, item] of manifest) {
		const href = wholeResourceHref(item.href);
		if (!href) continue;
		manifestIdsByHref.set(href, [...(manifestIdsByHref.get(href) ?? []), id]);
	}
	const guideElement = findElementByLocalName(doc, "guide");
	for (const reference of guideElement
		? childElementsByLocalName(guideElement, "reference")
		: []) {
		const href = wholeResourceHref(reference.getAttribute("href") ?? "");
		const guideTypes = splitSpaceSeparatedTokens(reference.getAttribute("type")).map((type) =>
			type.toLowerCase(),
		);
		if (!href || guideTypes.length === 0) continue;
		for (const id of manifestIdsByHref.get(href) ?? []) {
			const item = manifest.get(id);
			if (!item) continue;
			manifest.set(id, {
				...item,
				guideTypes: Array.from(new Set([...item.guideTypes, ...guideTypes])),
			});
		}
	}

	// Extract spine order (reading order)
	const spine: EpubPackageSpineItem[] = [];
	const spineElement = findElementByLocalName(doc, "spine");
	for (const itemref of spineElement ? childElementsByLocalName(spineElement, "itemref") : []) {
		const idref = itemref.getAttribute("idref");
		if (idref) {
			spine.push({
				idref,
				linear: itemref.getAttribute("linear") !== "no",
			});
		}
	}

	return { manifest, spine };
}

const EMPTY_SEMANTICS: EpubContentSemantics = {
	category: "unknown",
	epubTypes: [],
	roles: [],
};

function mergeUnique(parent: string[], own: string[]): string[] {
	if (own.length === 0) return parent;
	return Array.from(new Set([...parent, ...own]));
}

function semanticsForElement(parent: EpubContentSemantics, element: Element): EpubContentSemantics {
	const epubTypes = mergeUnique(
		parent.epubTypes,
		splitSpaceSeparatedTokens(element.getAttribute("epub:type")),
	);
	const roles = mergeUnique(
		parent.roles,
		splitSpaceSeparatedTokens(element.getAttribute("role")),
	);
	return {
		category: classifyEpubSemantics(epubTypes, roles),
		epubTypes,
		roles,
	};
}

function applyGuideSemantics(
	semantics: EpubContentSemantics,
	guideTypes: readonly string[],
): EpubContentSemantics {
	if (semantics.category !== "unknown" || guideTypes.length === 0) return semantics;
	const category = classifyEpubSemantics(guideTypes, []);
	if (category === "unknown") return semantics;
	return {
		...semantics,
		category,
		epubTypes: mergeUnique(
			semantics.epubTypes,
			guideTypes.map((type) => `guide:${type}`),
		),
	};
}

interface RelativeSemanticRange extends EpubContentSemantics {
	startPosition: number;
	endPosition: number;
}

interface ExtractedHtmlText {
	text: string;
	semantics: EpubContentSemantics;
	ranges: RelativeSemanticRange[];
}

function semanticsKey(semantics: EpubContentSemantics): string {
	return `${semantics.category}\u0000${semantics.epubTypes.join("\u0001")}\u0000${semantics.roles.join("\u0001")}`;
}

function extractTextAndSemanticsFromHtml(html: string, domParser: DOMParser): ExtractedHtmlText {
	// EPUB content documents are XHTML. Parsing them as text/html makes a
	// self-closing marker such as <span epub:type="pagebreak"/> consume the rest
	// of its paragraph, incorrectly applying the marker's semantics to prose.
	// Fall back to HTML only for genuinely non-XML source documents.
	let doc = domParser.parseFromString(html, "application/xhtml+xml");
	if (findElementByLocalName(doc, "parsererror")) {
		doc = domParser.parseFromString(html, "text/html");
	}
	const body = findElementByLocalName(doc, "body");
	const root = body ?? doc.documentElement;
	if (!root) return { text: "", semantics: EMPTY_SEMANTICS, ranges: [] };

	const characters: string[] = [];
	const states: EpubContentSemantics[] = [];
	const preservedWhitespace: boolean[] = [];
	const blockElementNames = new Set([
		"article",
		"aside",
		"blockquote",
		"dd",
		"div",
		"dt",
		"figcaption",
		"figure",
		"footer",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"header",
		"li",
		"main",
		"nav",
		"p",
		"pre",
		"section",
	]);
	const preformattedElementNames = new Set(["pre", "textarea"]);
	const maximumElementDepth = 256;

	const append = (
		text: string,
		semantics: EpubContentSemantics,
		preserveWhitespace = false,
	): void => {
		if (text.length === 0) return;
		for (let i = 0; i < text.length; i++) {
			characters.push(text.charAt(i));
			states.push(semantics);
			preservedWhitespace.push(preserveWhitespace);
		}
	};

	const removeTrailingCollapsedSpace = (): void => {
		while (
			characters.at(-1) === " " &&
			preservedWhitespace[preservedWhitespace.length - 1] === false
		) {
			characters.pop();
			states.pop();
			preservedWhitespace.pop();
		}
	};

	const appendCollapsedText = (text: string, semantics: EpubContentSemantics): void => {
		for (const character of text.replace(/[\t\n\f\r ]+/g, " ")) {
			if (character === " ") {
				const previousCharacter = characters.at(-1);
				if (!previousCharacter || /[\t\n\f\r ]/.test(previousCharacter)) continue;
			}
			append(character, semantics);
		}
	};

	const appendBlockSeparator = (semantics: EpubContentSemantics): void => {
		removeTrailingCollapsedSpace();
		let trailingNewlines = 0;
		for (let i = characters.length - 1; i >= 0; i--) {
			const part = characters[i];
			if (part !== "\n") break;
			trailingNewlines++;
		}
		if (trailingNewlines < 2) append("\n".repeat(2 - trailingNewlines), semantics);
	};

	interface WhitespaceContext {
		preformattedElement: boolean;
		xmlSpacePreserved: boolean;
	}

	const visit = (
		node: Node,
		inherited: EpubContentSemantics,
		whitespace: WhitespaceContext,
		depth: number,
	): void => {
		if (depth > maximumElementDepth) {
			throw new Error("EPUB XHTML exceeds the nesting-depth safety limit");
		}
		if (node.nodeType === 3) {
			// In ordinary XHTML prose, source-code line wrapping is collapsible
			// whitespace. Preserve explicitly preformatted content, normalizing only
			// CRLF to the newline representation used by the parser.
			const text = node.nodeValue ?? "";
			if (whitespace.preformattedElement || whitespace.xmlSpacePreserved) {
				append(text.replace(/\r\n?/g, "\n"), inherited, true);
			} else {
				appendCollapsedText(text, inherited);
			}
			return;
		}
		if (node.nodeType !== 1) return;

		const element = node as Element;
		const elementName = elementLocalName(element);
		if (elementName === "script" || elementName === "style") return;

		const semantics = semanticsForElement(inherited, element);
		if (elementName === "br") {
			removeTrailingCollapsedSpace();
			append("\n", semantics);
			return;
		}
		const isBlockElement = blockElementNames.has(elementName);
		if (isBlockElement) appendBlockSeparator(semantics);

		const xmlSpace = (
			element.getAttribute("xml:space") ??
			element.getAttributeNS("http://www.w3.org/XML/1998/namespace", "space")
		)
			?.trim()
			.toLowerCase();
		const childWhitespace: WhitespaceContext = {
			preformattedElement:
				whitespace.preformattedElement || preformattedElementNames.has(elementName),
			xmlSpacePreserved:
				xmlSpace === "preserve"
					? true
					: xmlSpace === "default"
						? false
						: whitespace.xmlSpacePreserved,
		};

		for (let i = 0; i < element.childNodes.length; i++) {
			const child = element.childNodes.item(i);
			if (child) visit(child, semantics, childWhitespace, depth + 1);
		}
		if (isBlockElement) appendBlockSeparator(semantics);
	};

	visit(
		root,
		EMPTY_SEMANTICS,
		{
			preformattedElement: false,
			xmlSpacePreserved: false,
		},
		0,
	);
	const rawText = characters.join("");
	let trimmedStart = 0;
	while (
		trimmedStart < rawText.length &&
		/[\t\n\f\r ]/.test(rawText[trimmedStart] ?? "") &&
		preservedWhitespace[trimmedStart] === false
	) {
		trimmedStart++;
	}
	let trimmedEnd = rawText.length;
	while (
		trimmedEnd > trimmedStart &&
		/[\t\n\f\r ]/.test(rawText[trimmedEnd - 1] ?? "") &&
		preservedWhitespace[trimmedEnd - 1] === false
	) {
		trimmedEnd--;
	}
	const annotated = {
		text: rawText.slice(trimmedStart, trimmedEnd),
		states: states.slice(trimmedStart, trimmedEnd),
	};

	const ranges: RelativeSemanticRange[] = [];
	let rangeStart = 0;
	while (rangeStart < annotated.text.length) {
		const semantics = annotated.states[rangeStart] ?? EMPTY_SEMANTICS;
		const key = semanticsKey(semantics);
		let rangeEnd = rangeStart + 1;
		while (
			rangeEnd < annotated.text.length &&
			semanticsKey(annotated.states[rangeEnd] ?? EMPTY_SEMANTICS) === key
		) {
			rangeEnd++;
		}
		ranges.push({ ...semantics, startPosition: rangeStart, endPosition: rangeEnd });
		rangeStart = rangeEnd;
	}

	const rootSemantics = semanticsForElement(EMPTY_SEMANTICS, root);
	const categoryWeights = new Map<EpubContentCategory, number>();
	for (const range of ranges) {
		const nonWhitespaceLength = annotated.text
			.slice(range.startPosition, range.endPosition)
			.replace(/\s/g, "").length;
		categoryWeights.set(
			range.category,
			(categoryWeights.get(range.category) ?? 0) + nonWhitespaceLength,
		);
	}
	const dominantRange = ranges.reduce<RelativeSemanticRange | undefined>((best, range) => {
		if (!best) return range;
		return (categoryWeights.get(range.category) ?? 0) >
			(categoryWeights.get(best.category) ?? 0)
			? range
			: best;
	}, undefined);
	const semantics: EpubContentSemantics = {
		category:
			rootSemantics.category !== "unknown"
				? rootSemantics.category
				: (dominantRange?.category ?? "unknown"),
		epubTypes: Array.from(new Set(ranges.flatMap((range) => range.epubTypes))),
		roles: Array.from(new Set(ranges.flatMap((range) => range.roles))),
	};

	return { text: annotated.text, semantics, ranges };
}

/**
 * Extract text content from HTML/XHTML, stripping all tags.
 * Preserves paragraph structure by inserting double newlines between block elements.
 */
export function extractTextFromHtml(html: string, domParser: DOMParser): string {
	return extractTextAndSemanticsFromHtml(html, domParser).text;
}

/**
 * Parse an EPUB file and extract its text content.
 *
 * @param data - The EPUB file as an ArrayBuffer
 * @param domParser - A DOMParser instance (injected for testability)
 * @returns Parsed EPUB text and structural ranges
 */
export async function parseEpub(data: ArrayBuffer, domParser: DOMParser): Promise<ParsedEpub> {
	const zip = await loadValidatedEpubArchive(data);

	// 1. Find and parse container.xml to get rootfile path
	const containerFile = zip.file("META-INF/container.xml");
	if (!containerFile) {
		throw new Error("Invalid EPUB: missing META-INF/container.xml");
	}
	const containerXml = await readBoundedEpubText(containerFile, "container document");
	const rootfilePath = parseContainerXml(containerXml, domParser);

	// 2. Parse content.opf (package document)
	const opfFile = zip.file(rootfilePath);
	if (!opfFile) {
		throw new Error(`Invalid EPUB: missing package document at ${rootfilePath}`);
	}
	const opfContent = await readBoundedEpubText(opfFile, "package document");
	const { manifest, spine } = parsePackageDocument(opfContent, domParser);

	// 3. Extract text from each spine item in order
	let fullText = "";
	const spineItems: EpubSpineItem[] = [];
	const semanticRanges: EpubSemanticTextRange[] = [];

	for (let i = 0; i < spine.length; i++) {
		const packageSpineItem = spine[i];
		if (!packageSpineItem) continue;
		const itemId = packageSpineItem.idref;

		const item = manifest.get(itemId);
		if (!item) {
			console.warn("Quote Leap skipped a spine item missing from the EPUB manifest.");
			continue;
		}
		// The EPUB navigation document is machine-readable navigation, not prose.
		// Do not add it to searchable text.
		if (item.properties.includes("nav")) continue;

		const itemPath = resolveArchiveHref(rootfilePath, item.href);
		if (!itemPath) continue;

		// Only process HTML/XHTML content
		if (
			!item.mediaType.includes("html") &&
			!item.mediaType.includes("xml") &&
			!itemPath.endsWith(".html") &&
			!itemPath.endsWith(".xhtml") &&
			!itemPath.endsWith(".htm")
		) {
			continue;
		}

		const htmlFile = zip.file(itemPath);
		if (!htmlFile) {
			console.warn("Quote Leap skipped a missing EPUB content file.");
			continue;
		}

		const htmlContent = await readBoundedEpubText(
			htmlFile,
			"content document",
			MAX_EPUB_TEXT_ENTRY_BYTES,
		);
		const extracted = extractTextAndSemanticsFromHtml(htmlContent, domParser);
		const itemText = extracted.text;
		const itemSemantics = applyGuideSemantics(extracted.semantics, item.guideTypes);
		const itemRanges = extracted.ranges.map((range) => ({
			...applyGuideSemantics(range, item.guideTypes),
			startPosition: range.startPosition,
			endPosition: range.endPosition,
		}));

		if (itemText.length > 0) {
			const separatorLength = fullText.length > 0 ? 2 : 0;
			if (
				fullText.length + separatorLength + itemText.length >
				MAX_EXTRACTED_EPUB_CHARACTERS
			) {
				throw new Error("EPUB extracted text exceeds the 5-million-character safety limit");
			}
			// The separator belongs between items, so account for it before recording
			// this item's exact offset.
			if (fullText.length > 0) fullText += "\n\n";
			const textOffset = fullText.length;

			spineItems.push({
				textOffset,
				textLength: itemText.length,
				linear: packageSpineItem.linear,
				semantics: itemSemantics,
			});
			for (const range of itemRanges) {
				semanticRanges.push({
					category: range.category,
					epubTypes: range.epubTypes,
					roles: range.roles,
					startPosition: textOffset + range.startPosition,
					endPosition: textOffset + range.endPosition,
					linear: packageSpineItem.linear,
				});
			}
			fullText += itemText;
		}
	}

	return {
		spine: spineItems,
		semanticRanges,
		fullText,
	};
}
