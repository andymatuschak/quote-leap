import { EditorView, ViewPlugin } from "@codemirror/view";
import {
	editorInfoField,
	editorLivePreviewField,
	Keymap,
	MarkdownRenderChild,
	MarkdownView,
	type MarkdownPostProcessorContext,
	type PaneType,
	type WorkspaceLeaf,
} from "obsidian";
import {
	parseEpubLink,
	type TextQuoteSelectorFragment,
	type ParsedEpubLink,
} from "../utils/epubLinkParser";
import { parseMarkdownLink, type ParsedMarkdownLink } from "../utils/markdownLinkParser";
import { markdownLinkDestinations } from "../utils/linkedEpubQuotes";
import { parsePdfLink, type ParsedPdfLink } from "../utils/pdfLinkParser";
import { sourceHrefForRenderedLink } from "../utils/renderedSourceLink";

export interface SourceLinkHandlerConfig {
	openMarkdownInView: (link: ParsedMarkdownLink, newLeaf?: PaneType) => void;
	openEpubInView: (
		epubPath: string,
		selector?: TextQuoteSelectorFragment,
		newLeaf?: PaneType | boolean,
		isVaultPath?: boolean,
		origin?: SourceLinkOrigin,
	) => void;
	openPdfInView: (
		link: ParsedPdfLink,
		newLeaf?: PaneType | boolean,
		origin?: SourceLinkOrigin,
	) => void;
}

export interface SourceLinkOrigin {
	leaf?: WorkspaceLeaf;
	sourcePath?: string;
}

type ParsedSourceLink = ParsedEpubLink | ParsedPdfLink | ParsedMarkdownLink;

function parseSourceLink(href: string): ParsedSourceLink | null {
	const epub = parseEpubLink(href);
	if (epub) return epub;
	const pdf = parsePdfLink(href);
	// External PDFs remain in the system viewer. Ordinary PDF/page links retain
	// Obsidian's normal behavior; Quote Leap handles anchored citations only.
	if (pdf?.isVaultPath && (pdf.selector || pdf.selection)) return pdf;
	return parseMarkdownLink(href);
}

/**
 * Extract URL from markdown link at position
 * Handles formats: [text](url) or <url>
 */
function extractLinkUrlAtPosition(view: EditorView, pos: number): string | null {
	const line = view.state.doc.lineAt(pos);
	const posInLine = pos - line.from;
	return (
		markdownLinkDestinations(line.text).find(
			(link) => link.start <= posInLine && posInLine <= link.end,
		)?.value ?? null
	);
}

function parsedAnchor(target: EventTarget | null, markdown?: string): ParsedSourceLink | null {
	const element = eventTargetElement(target);
	if (!element) return null;
	const anchor = element.closest("a");
	const href = anchor?.getAttribute("data-href") ?? anchor?.getAttribute("href");
	if (!href) return null;
	// Obsidian partially decodes rendered hrefs. Recover the original source so
	// a literal percent sequence in the book or quote is never decoded twice.
	const sourceHref = sourceHrefForRenderedLink(href, markdown);
	if (sourceHref) return parseSourceLink(sourceHref);
	// Anchors (including legacy PDF selections) require original source. With no
	// recoverable source, only a plain EPUB path without percent escapes is safe
	// to parse directly; all other links keep Obsidian's ordinary navigation.
	return /[%#]/.test(href) ? null : parseEpubLink(href);
}

function eventTargetElement(target: EventTarget | null): Element | null {
	if (!target || typeof target !== "object" || !("closest" in target)) return null;
	return typeof target.closest === "function" ? (target as Element) : null;
}

function requestedPane(event: MouseEvent): PaneType | undefined {
	if (!Keymap.isModEvent(event)) return undefined;
	return event.altKey ? "split" : "tab";
}

function isEditorLinkActivation(target: Element, livePreview: boolean, modified: boolean): boolean {
	if (
		target.closest(
			".HyperMD-codeblock, .cm-inline-code, .cm-hmd-codeblock, .cm-hmd-frontmatter, .cm-comment, .cm-math, code, pre",
		)
	)
		return false;
	if (modified) return Boolean(target.closest("a, .cm-link, .cm-hmd-internal-link, .cm-url"));
	if (!livePreview || target.closest(".cm-formatting, .cm-url")) return false;
	// Live Preview renders Markdown link labels as underlined CodeMirror spans.
	// A click on raw syntax or unrelated text should stay an editing gesture.
	return Boolean(
		target.closest("a") ||
		target.closest(".cm-underline")?.closest(".cm-link, .cm-hmd-internal-link"),
	);
}

function openParsedLink(
	config: SourceLinkHandlerConfig,
	parsed: ParsedSourceLink,
	event: MouseEvent,
	origin?: SourceLinkOrigin,
): void {
	if ("markdownPath" in parsed) {
		config.openMarkdownInView(parsed, requestedPane(event));
		return;
	}
	if ("pdfPath" in parsed) {
		config.openPdfInView(parsed, requestedPane(event), origin);
		return;
	}
	config.openEpubInView(
		parsed.epubPath,
		parsed.selector,
		requestedPane(event),
		parsed.isVaultPath,
		origin,
	);
}

class SourceReadingViewLinkHandler extends MarkdownRenderChild {
	constructor(
		containerEl: HTMLElement,
		private context: MarkdownPostProcessorContext,
		private config: SourceLinkHandlerConfig,
	) {
		super(containerEl);
	}

	onload(): void {
		this.registerDomEvent(this.containerEl, "click", (event) => {
			const parsed = parsedAnchor(
				event.target,
				this.context.getSectionInfo(this.containerEl)?.text,
			);
			if (!parsed) return;
			event.preventDefault();
			event.stopPropagation();
			openParsedLink(this.config, parsed, event, { sourcePath: this.context.sourcePath });
		});
	}
}

/** Add source-citation link handling to rendered Markdown (Reading view). */
export function handleReadingViewSourceLinks(
	element: HTMLElement,
	context: MarkdownPostProcessorContext,
	config: SourceLinkHandlerConfig,
): void {
	context.addChild(new SourceReadingViewLinkHandler(element, context, config));
}

/**
 * Create CodeMirror extension to handle source-citation link clicks.
 */
export function createSourceLinkHandler(config: SourceLinkHandlerConfig) {
	return ViewPlugin.fromClass(
		class {
			private clickHandler: (event: MouseEvent) => void;

			constructor(private view: EditorView) {
				this.clickHandler = this.handleClick.bind(this);
				this.view.dom.addEventListener("click", this.clickHandler);
			}

			destroy(): void {
				this.view.dom.removeEventListener("click", this.clickHandler);
			}

			private handleClick(event: MouseEvent): void {
				const target = eventTargetElement(event.target);
				const livePreview = this.view.state.field(editorLivePreviewField, false) === true;
				if (
					!target ||
					event.button !== 0 ||
					!isEditorLinkActivation(target, livePreview, Boolean(Keymap.isModEvent(event)))
				)
					return;

				let parsed: ParsedSourceLink | null;
				if (target.closest("a")) {
					parsed = parsedAnchor(target, this.view.state.doc.toString());
				} else {
					const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
					const url = pos === null ? null : extractLinkUrlAtPosition(this.view, pos);
					parsed = url ? parseSourceLink(url) : null;
				}
				if (!parsed) return;
				event.preventDefault();
				event.stopPropagation();
				this.openSourceLink(parsed, event);
			}

			private openSourceLink(parsed: ParsedSourceLink, event: MouseEvent): void {
				const info = this.view.state.field(editorInfoField);
				const origin: SourceLinkOrigin | undefined =
					info instanceof MarkdownView
						? { leaf: info.leaf, sourcePath: info.file?.path }
						: undefined;
				openParsedLink(config, parsed, event, origin);
			}
		},
	);
}
