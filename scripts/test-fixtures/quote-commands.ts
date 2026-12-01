import type { MarkdownView } from "obsidian";
// Isolate Obsidian mocks from the rest of the test suite.
import assert from "node:assert/strict";
import { stdout } from "node:process";
import { mock } from "bun:test";
import { EditorState, StateField, type ChangeSet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { parseHTML } from "linkedom";
import type { EditorPosition, EditorTransaction } from "obsidian";
import type QuoteLeapPlugin from "../../src/main";
import type { SourceDocument } from "../../src/sources/types";

const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(self, { window, document, MutationObserver: window.MutationObserver });
Object.assign(document, { getSelection: () => null, hasFocus: () => false });
Object.assign(window, {
	requestAnimationFrame: () => 1,
	cancelAnimationFrame() {},
});

class TestEditor {
	private localState: EditorState;
	cm?: EditorView;
	transactions: ChangeSet[] = [];

	constructor(text: string) {
		this.localState = EditorState.create({ doc: text });
	}
	get state(): EditorState {
		return this.cm?.state ?? this.localState;
	}
	getValue(): string {
		return this.state.doc.toString();
	}
	getCursor(): EditorPosition {
		return this.offsetToPos(this.state.selection.main.head);
	}
	posToOffset({ line, ch }: EditorPosition): number {
		return this.state.doc.line(line + 1).from + ch;
	}
	offsetToPos(offset: number): EditorPosition {
		const line = this.state.doc.lineAt(offset);
		return { line: line.number - 1, ch: offset - line.from };
	}
	transaction({ changes = [] }: EditorTransaction): void {
		const transaction = this.state.update({
			changes: changes.map(({ from, to, text }) => ({
				from: this.posToOffset(from),
				to: this.posToOffset(to ?? from),
				insert: text,
			})),
		});
		this.transactions.push(transaction.changes);
		if (this.cm) this.cm.dispatch(transaction);
		else this.localState = transaction.state;
	}
}

class TestMarkdownView {
	file = { path: "note.md" };
	leaf: { view: TestMarkdownView | null } = { view: this };
	app = { workspace: { getActiveViewOfType: () => this } };
	editor: TestEditor;
	clock = 0;
	yieldToEditor: (() => void) | undefined;
	containerEl = {
		ownerDocument: {
			defaultView: {
				performance: { now: () => this.clock },
				setTimeout: (callback: () => void) => {
					queueMicrotask(() => {
						this.yieldToEditor?.();
						callback();
					});
				},
			},
		},
	};

	constructor(text: string) {
		this.editor = new TestEditor(text);
	}

	asPlugin(): QuoteLeapPlugin {
		return { app: this.app } as unknown as QuoteLeapPlugin;
	}
}

const editorInfoField = StateField.define<TestMarkdownView | null>({
	create: () => null,
	update: (value) => value,
});
const notices: string[] = [];
let selectedSource: ((source: SourceDocument, processAll: boolean) => void) | undefined;
let offersProcessAll = false;
await mock.module("obsidian", () => ({
	editorInfoField,
	MarkdownView: TestMarkdownView,
	Notice: class {
		constructor(message: string) {
			notices.push(message);
		}
	},
	setIcon() {},
}));

await mock.module("../../src/ui/sourceSelector", () => ({
	SourceSelector: class {
		constructor(
			_app: unknown,
			private readonly onChoose: (source: SourceDocument, processAll: boolean) => void,
			private readonly offerProcessAll = false,
		) {}
		open(): void {
			selectedSource = this.onChoose;
			offersProcessAll = this.offerProcessAll;
		}
	},
}));

const { processAllQuotes } = await import("../../src/commands/processAllQuotes");
const { processQuoteUnderCursor } = await import("../../src/commands/processQuoteUnderCursor");
const { quoteDirectiveAction } = await import("../../src/extensions/quoteDirectiveAction");
const { failedQuoteHighlighter } = await import("../../src/extensions/failedQuoteHighlighter");

const first = "The quick brown fox jumps over the lazy dog.";
const second = "Many curious readers return to familiar passages.";
const equation = "$$\nx = y\n$$";
const missing = "quote Disconnected elephants acquired seventeen saxophones.";
const original = ["quote " + first, equation, "", missing, "", "quote " + second].join("\n");
const source: SourceDocument = {
	textContent: first + "\n\n" + second,
	createSourceLink: () => "[↗](source.md)",
};

function chooseSource(document: SourceDocument = source, processAll = offersProcessAll): void {
	const onChoose = selectedSource;
	assert(onChoose, "The command opened the source picker");
	selectedSource = undefined;
	onChoose(document, processAll);
}

{
	const note = new TestMarkdownView(original);
	await processAllQuotes(note.asPlugin());
	chooseSource();
	assert.equal(
		note.editor.getValue(),
		[
			"> " + first + " [↗](source.md)",
			equation,
			"",
			missing,
			"",
			"> " + second + " [↗](source.md)",
		].join("\n"),
	);
	assert.equal(note.editor.transactions.length, 1);
	const before = EditorState.create({ doc: original }).doc;
	const batchEdit = note.editor.transactions[0]!;
	assert.equal(batchEdit.invert(before).apply(note.editor.state.doc).toString(), original);
	assert.equal(notices.at(-1), "1 failed to match");
}

for (const process of [processQuoteUnderCursor, processAllQuotes]) {
	const editedNote = new TestMarkdownView(original);
	await process(editedNote.asPlugin());
	const editing = { from: { line: 1, ch: 0 }, text: "Important edit" };
	editedNote.editor.transaction({ changes: [editing] });
	const edited = editedNote.editor.getValue();
	chooseSource();
	assert.equal(editedNote.editor.getValue(), edited);
	assert.equal(editedNote.editor.transactions.length, 1);
	assert.match(notices.at(-1) ?? "", /changed while choosing a source/);

	const switchedNote = new TestMarkdownView(original);
	await process(switchedNote.asPlugin());
	switchedNote.file = { path: "other.md" };
	chooseSource();
	assert.equal(switchedNote.editor.getValue(), original);
	assert.equal(switchedNote.editor.transactions.length, 0);
	assert.match(notices.at(-1) ?? "", /changed while choosing a source/);
}

{
	const note = new TestMarkdownView(original);
	note.yieldToEditor = () => {
		note.file = { path: "other.md" };
	};
	await processAllQuotes(note.asPlugin());
	chooseSource({
		...source,
		createSourceLink: () => {
			note.clock += 17;
			return "[↗](source.md)";
		},
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(note.editor.getValue(), original);
	assert.equal(note.editor.transactions.length, 0);
	assert.match(notices.at(-1) ?? "", /changed while quotes were processing/);
}

{
	const note = new TestMarkdownView(
		["quote " + first, "$$\nquote Literal math contents.\n$$", "", "Quote " + second].join(
			"\n",
		),
	);
	const editor = new EditorView({
		doc: note.editor.getValue(),
		parent: document.body,
		extensions: [
			editorInfoField.init(() => note),
			quoteDirectiveAction,
			failedQuoteHighlighter,
		],
	});
	note.editor.cm = editor;
	try {
		const buttons = () =>
			editor.dom.querySelectorAll<HTMLButtonElement>(".quote-leap-process-quote");
		assert.equal(buttons().length, 2);
		assert.equal(buttons()[1]?.type, "button");
		assert.equal(buttons()[1]?.getAttribute("aria-label"), "Process this quote");
		buttons()[1]!.click();
		assert(offersProcessAll);
		chooseSource(source, false);
		assert.equal(buttons().length, 1);
		assert.equal(
			note.editor.getValue(),
			[
				"quote " + first,
				"$$\nquote Literal math contents.\n$$",
				"",
				"> " + second + " [↗](source.md)",
			].join("\n"),
		);
		buttons()[0]!.click();
		assert(!offersProcessAll);
		chooseSource();
		assert.equal(buttons().length, 0);
	} finally {
		editor.destroy();
	}
}

{
	const note = new TestMarkdownView(["quote " + first, "", "quote " + second].join("\n"));
	const { processQuoteAtOffset } = await import("../../src/commands/processQuoteUnderCursor");
	processQuoteAtOffset(note as unknown as MarkdownView, 0, true);
	assert(offersProcessAll);
	chooseSource();
	assert.equal(
		note.editor.getValue(),
		["> " + first + " [↗](source.md)", "", "> " + second + " [↗](source.md)"].join("\n"),
	);
	assert.equal(note.editor.transactions.length, 1);
}

stdout.write("Quote command regressions passed\n");
