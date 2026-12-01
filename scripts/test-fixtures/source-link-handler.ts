import assert from "node:assert/strict";
import { stdout } from "node:process";
import { mock } from "bun:test";
import { DOMParser } from "linkedom";
import type { EditorView } from "@codemirror/view";

const livePreviewField = Symbol();
class MarkdownView {}
await mock.module("obsidian", () => ({
	editorInfoField: Symbol(),
	editorLivePreviewField: livePreviewField,
	Keymap: { isModEvent: (event: MouseEvent) => event.metaKey || event.ctrlKey },
	MarkdownRenderChild: class {},
	MarkdownView,
}));

const { createSourceLinkHandler } = await import("../../src/extensions/sourceLinkHandler");
const markdown = "> Excerpt [↗](<Books/100%2520proof.pdf#page=2&selection=1,0,1,5>)";
const pdfCalls: Array<{ path: string; pane: unknown }> = [];
const markdownCalls: string[] = [];
const epubCalls: string[] = [];
const plugin = createSourceLinkHandler({
	openPdfInView: (link, pane) => pdfCalls.push({ path: link.pdfPath, pane }),
	openMarkdownInView: (link) => markdownCalls.push(link.markdownPath),
	openEpubInView: (path) => epubCalls.push(path),
});
// Use the actual installed listener with CodeMirror's editor coordinates stubbed.
const factory = plugin as unknown as { create(view: EditorView): { destroy(): void } };

function click(
	markup: string,
	{
		livePreview = true,
		modified = false,
		altKey = false,
		line = markdown,
		position = line.indexOf("↗"),
	}: {
		livePreview?: boolean;
		modified?: boolean;
		altKey?: boolean;
		line?: string;
		position?: number;
	} = {},
): boolean {
	const parser = new DOMParser() as unknown as {
		parseFromString(markup: string, type: "text/html"): Document;
	};
	const document = parser.parseFromString(`<html><body>${markup}</body></html>`, "text/html");
	const dom = document.body;
	const target = dom.querySelector("[data-click]");
	assert(target);
	const view = {
		dom,
		state: {
			field: (field: symbol) => (field === livePreviewField ? livePreview : undefined),
			doc: { toString: () => line, lineAt: () => ({ from: 0, text: line }) },
		},
		posAtCoords: () => position,
	} as unknown as EditorView;
	const instance = factory.create(view);
	const event = new document.defaultView!.Event("click", { bubbles: true, cancelable: true });
	Object.assign(event, { button: 0, metaKey: modified, altKey, clientX: 0, clientY: 0 });
	target.dispatchEvent(event);
	instance.destroy();
	return event.defaultPrevented;
}

const label = '<span class="cm-link"><span class="cm-underline" data-click>↗</span></span>';
const rawUrl = '<span class="cm-url cm-formatting" data-click>Books/100%2520proof.pdf</span>';
assert(click(label));
assert.deepEqual(pdfCalls, [{ path: "Books/100%20proof.pdf", pane: undefined }]);
assert(click(label, { modified: true }));
assert(click(label, { modified: true, altKey: true }));
assert.equal(pdfCalls[1]?.pane, "tab");
assert.equal(pdfCalls[2]?.pane, "split");
assert(!click(label, { livePreview: false }));
assert(!click(rawUrl));
assert(!click(rawUrl, { livePreview: false }));
assert(!click("<span data-click>ordinary text</span>"));
assert(!click(`<div class="HyperMD-codeblock">${label}</div>`, { modified: true }));
assert(!click(`<div class="cm-hmd-frontmatter">${label}</div>`, { modified: true }));
assert(!click(`<span class="cm-inline-code">${label}</span>`));
assert(!click(`<span class="cm-comment">${label}</span>`, { modified: true }));
assert.equal(pdfCalls.length, 3);

assert(click(rawUrl, { livePreview: false, modified: true }));
assert.equal(pdfCalls.at(-1)?.pane, "tab");
assert(click('<a data-click data-href="Books/100%20proof.pdf#page=2&selection=1,0,1,5">↗</a>'));
assert.deepEqual(pdfCalls.at(-1), { path: "Books/100%20proof.pdf", pane: undefined });

const codeLine = "[↗](Books/Example.epub)";
assert(!click("<span data-click>↗</span>", { line: codeLine }));
assert(click(label, { line: codeLine }));
assert.deepEqual(epubCalls, ["Books/Example.epub"]);
assert(
	click(label, {
		line: "[↗](<Notes/100%2520proof.md#selector%28type=TextQuoteSelector,exact=quoted%20text%29>)",
	}),
);
assert.deepEqual(markdownCalls, ["Notes/100%20proof.md"]);
assert(!click(label, { line: "[↗](<Notes/Reading.md#Heading>)" }));
assert(
	!click(label, { line: "[↗](<../Reading.md#selector%28type=TextQuoteSelector,exact=text%29>)" }),
);
assert(
	!click(label, {
		line: "[↗](<file:///Reading.md#selector%28type=TextQuoteSelector,exact=text%29>)",
	}),
);
stdout.write("Source link activation regressions passed\n");
