// Run in its own Bun process: Obsidian runtime mocks must not leak into other tests.
import assert from "node:assert/strict";
import { stdout } from "node:process";
import { mock } from "bun:test";
import type { App } from "obsidian";

// Drive only the manager's window timers; leave Bun's own timers untouched.
const timers = new Map<number, () => void>();
let nextTimer = 0;
Object.defineProperty(self, "window", {
	value: {
		setTimeout(callback: () => void, delay = 0) {
			const id = ++nextTimer;
			timers.set(id, callback);
			// Cooperative matching yields need to complete even during explicit
			// navigation; only the debounced refresh waits for the test's clock.
			if (delay === 0) {
				queueMicrotask(() => {
					const pending = timers.get(id);
					timers.delete(id);
					pending?.();
				});
			}
			return id;
		},
		clearTimeout(id?: number) {
			if (id !== undefined) timers.delete(id);
		},
	},
});

class File {
	stat = { mtime: 1, size: 1 };
	extension = "pdf";
	constructor(public path: string) {}
}
class Markdown {
	containerEl = { isShown: () => true };
	constructor(
		public file: File,
		private text: string,
	) {}
	getViewData() {
		return this.text;
	}
}
const notices: string[] = [];
await mock.module("obsidian", () => ({
	Component: class {
		registerEvent() {}
	},
	TFile: File,
	MarkdownView: Markdown,
	Notice: class {
		constructor(message: string) {
			notices.push(message);
		}
	},
	loadPdfJs: async () => ({}),
}));

const resolved: string[] = [];
interface FakeRange {
	pageNumber: number;
	itemIndex: number;
	startOffset: number;
	endOffset: number;
}
const specialRanges = new Map<string, FakeRange[]>();
const ambiguousSelectors = new Set<string>();
const missingSelectors = new Set<string>();
const limitedSelectors = new Set<string>();
await mock.module("../../src/sources/pdf/pdfAnchors", () => ({
	createPdfAnchorIndex: () => ({}),
	legacyPdfSelectionRanges: () => [],
	resolvePdfSelector: (_index: unknown, selector: { exact: string }) => {
		resolved.push(selector.exact);
		if (missingSelectors.has(selector.exact)) return { status: "missing" };
		if (limitedSelectors.has(selector.exact)) return { status: "limited" };
		const match = {
			start: 0,
			end: 1,
			errors: 0,
			ranges: specialRanges.get(selector.exact) ?? [
				{
					pageNumber: 1,
					itemIndex: Number(selector.exact.match(/\d+/)?.[0] ?? 0),
					startOffset: 0,
					endOffset: 1,
				},
			],
		};
		return ambiguousSelectors.has(selector.exact)
			? { status: "ambiguous", firstMatch: match }
			: { status: "resolved", ...match };
	},
}));

class Adapter {
	painted: FakeRange[][] = [];
	scrolled: number[] = [];
	flashed: FakeRange[][] = [];
	target: FakeRange[] = [];
	targetClears = 0;
	destroyed = false;
	events: string[] = [];
	setRanges(ranges: FakeRange[]) {
		this.painted.push(ranges);
	}
	scrollTo(range: FakeRange) {
		this.events.push("scroll");
		this.scrolled.push(range.itemIndex);
	}
	flashTarget(ranges: FakeRange[]) {
		assert(!this.destroyed, "A disposed adapter must not receive a target flash");
		this.events.push("flash");
		this.target = ranges.map((range) => ({ ...range }));
		this.flashed.push(this.target);
	}
	clearTarget() {
		this.events.push("clear");
		this.targetClears++;
		this.target = [];
	}
	cancelScroll() {}
	destroy() {
		this.destroyed = true;
		this.clearTarget();
	}
}
await mock.module("../../src/ui/nativePdfAdapter", () => ({
	NativePdfAdapter: { create: async (view: { adapter: Adapter }) => view.adapter },
}));

const { PdfReaderManager } = await import("../../src/ui/pdfReaderManager");
const { parsePdfLink } = await import("../../src/utils/pdfLinkParser");
const { pdfLinkKey } = await import("../../src/utils/linkedPdfQuotes");

async function refreshCompanions(manager: InstanceType<typeof PdfReaderManager>): Promise<void> {
	const internal = manager as unknown as {
		scheduleRefresh(): void;
		refreshSession(session: unknown): Promise<void>;
	};
	const original = internal.refreshSession.bind(manager);
	const pending: Promise<void>[] = [];
	internal.refreshSession = (session) => {
		const result = original(session);
		pending.push(result);
		return result;
	};
	try {
		internal.scheduleRefresh();
		internal.scheduleRefresh();
		assert.equal(timers.size, 1, "Companion refreshes should share one debounced timer");
		const callbacks = [...timers.values()];
		timers.clear();
		for (const callback of callbacks) callback();
		// Await the actual work launched by the timer, not a wall-clock allowance.
		await Promise.all(pending);
	} finally {
		internal.refreshSession = original;
	}
}

function citation(path: string, number: number) {
	return `${path}#page=1&selector(type=TextQuoteSelector,exact=passage%20${number})`;
}
function link(path: string, number: number) {
	const result = parsePdfLink(citation(path, number));
	assert(result);
	return result;
}

class Leaf {
	view = { adapter: new Adapter(), containerEl: { isShown: () => this.visible } };
	openedSubpaths: string[] = [];
	visible = true;
	beforeOpen: (() => Promise<void>) | undefined;
	constructor(public file: File) {}
	getViewState() {
		return { state: { file: this.file.path } };
	}
	async openFile(file: File, options?: { eState: { subpath: string } }) {
		await this.beforeOpen?.();
		this.file = file;
		if (options) this.openedSubpaths.push(options.eState.subpath);
	}
	async loadIfDeferred() {}
}

function setup(paths: string[], markdown = "", textLength = 1) {
	const files = paths.map((path) => new File(path));
	const leaves = files.map((file) => new Leaf(file));
	const note = new Markdown(new File("note.md"), markdown);
	const noteLeaf = { view: note };
	const revealed: string[] = [];
	const parsed: string[] = [];
	const app = {
		workspace: {
			on: () => ({}),
			onLayoutReady: () => {},
			getLeavesOfType: (type: string) => (type === "pdf" ? leaves : [noteLeaf]),
			revealLeaf: async (leaf: Leaf) => {
				revealed.push(leaf.file.path);
			},
		},
		vault: {
			on: () => ({}),
			getFileByPath: (path: string) => files.find((file) => file.path === path),
		},
		metadataCache: { getFirstLinkpathDest: () => null },
	};
	const manager = new PdfReaderManager(app as unknown as App);
	(manager as unknown as { getDocument: (file: File) => Promise<unknown> }).getDocument = async (
		file,
	) => {
		parsed.push(file.path);
		return { parsed: { text: "x".repeat(textLength) }, index: {}, resolutions: new Map() };
	};
	return { manager, leaves, revealed, parsed, noteLeaf };
}

// A slow earlier click cannot reveal its leaf after a newer click completed.
{
	const { manager, leaves, revealed } = setup(["a.pdf", "b.pdf"]);
	let release!: () => void;
	leaves[0]!.beforeOpen = () =>
		new Promise<void>((resolve) => {
			release = resolve;
		});
	const earlier = manager.open(link("a.pdf", 1));
	await manager.open(link("b.pdf", 2));
	release();
	await earlier;
	assert.deepEqual(revealed, ["b.pdf"]);
	manager.onunload();
}

// Background companion work must not exhaust the clicked passage's budget first.
{
	const markdown = Array.from(
		{ length: 35 },
		(_, i) => `> passage ${i} [↗](<${citation("book.pdf", i)}>)`,
	).join("\n\n");
	const { manager, leaves, noteLeaf } = setup(["book.pdf"], markdown, 1_000_000);
	resolved.length = 0;
	await manager.open(link("book.pdf", 99), undefined, {
		leaf: noteLeaf,
		sourcePath: "note.md",
	} as never);
	assert.equal(resolved[0], "passage 99");
	assert.deepEqual(leaves[0]!.view.adapter.scrolled, [99]);
	manager.onunload();
}

// Hidden native PDF tabs should not start background extraction.
{
	const markdown = `> passage 1 [↗](<${citation("hidden.pdf", 1)}>)`;
	const { manager, leaves, parsed } = setup(["hidden.pdf"], markdown);
	leaves[0]!.visible = false;
	await refreshCompanions(manager);
	assert.deepEqual(parsed, []);
	manager.onunload();
}

// A parse completing after the native leaf switches files must not paint or scroll.
{
	const { manager, leaves } = setup(["before.pdf", "after.pdf"]);
	let release!: (value: unknown) => void;
	let began!: () => void;
	const started = new Promise<void>((resolve) => {
		began = resolve;
	});
	(manager as unknown as { getDocument: () => Promise<unknown> }).getDocument = () => {
		began();
		return new Promise((resolve) => {
			release = resolve;
		});
	};
	const navigation = manager.open(link("before.pdf", 1));
	await started;
	leaves[0]!.file = leaves[1]!.file;
	release({ parsed: { text: "x" }, index: {}, resolutions: new Map() });
	await navigation;
	assert.deepEqual(leaves[0]!.view.adapter.scrolled, []);
	assert.deepEqual(leaves[0]!.view.adapter.flashed, []);
	assert(leaves[0]!.view.adapter.painted.every((ranges) => ranges.length === 0));
	manager.onunload();
}

// Explicit navigation flashes the entire resolved passage, including disjoint
// items on multiple pages. Companion refreshes neither flash nor restart it.
{
	const crossPageRanges: FakeRange[] = [
		{ pageNumber: 3, itemIndex: 12, startOffset: 4, endOffset: 18 },
		{ pageNumber: 3, itemIndex: 19, startOffset: 0, endOffset: 9 },
		{ pageNumber: 4, itemIndex: 2, startOffset: 0, endOffset: 13 },
	];
	specialRanges.set("passage 314", crossPageRanges);
	const markdown = `> passage 314 [↗](<${citation("cross-page.pdf", 314)}>)`;
	const { manager, leaves, noteLeaf } = setup(["cross-page.pdf"], markdown);
	const adapter = leaves[0]!.view.adapter;
	await refreshCompanions(manager);
	assert.deepEqual(adapter.painted.at(-1), crossPageRanges);
	assert.deepEqual(adapter.flashed, []);
	assert.deepEqual(adapter.target, []);
	await manager.open(link("cross-page.pdf", 314), undefined, {
		leaf: noteLeaf,
		sourcePath: "note.md",
	} as never);
	assert.deepEqual(adapter.flashed, [crossPageRanges]);
	assert.deepEqual(adapter.scrolled, [12]);
	assert(adapter.events.indexOf("scroll") < adapter.events.indexOf("flash"));
	const clearsAfterClick = adapter.targetClears;
	await refreshCompanions(manager);
	assert.deepEqual(adapter.flashed, [crossPageRanges]);
	assert.deepEqual(adapter.target, crossPageRanges);
	assert.deepEqual(adapter.scrolled, [12]);
	assert.equal(adapter.targetClears, clearsAfterClick);
	assert.deepEqual(adapter.painted.at(-1), crossPageRanges);
	manager.onunload();
	await Promise.resolve();
	assert(adapter.destroyed);
	assert.deepEqual(adapter.target, []);
	specialRanges.delete("passage 314");
}

// Ambiguity remains cached and unhighlighted during companion refreshes. An
// explicit click alone navigates to and flashes the full first-match ranges,
// with the ambiguity notice repeated on every click, including cache hits.
{
	const firstMatchRanges: FakeRange[] = [
		{ pageNumber: 2, itemIndex: 17, startOffset: 3, endOffset: 15 },
		{ pageNumber: 3, itemIndex: 1, startOffset: 0, endOffset: 8 },
	];
	ambiguousSelectors.add("passage 271");
	specialRanges.set("passage 271", firstMatchRanges);
	const markdown = [271, 7]
		.map((number) => `> passage ${number} [↗](<${citation("ambiguous.pdf", number)}>)`)
		.join("\n\n");
	const { manager, leaves, noteLeaf } = setup(["ambiguous.pdf"], markdown);
	const adapter = leaves[0]!.view.adapter;
	const document = {
		parsed: { text: "x" },
		index: {},
		resolutions: new Map<string, { status: string }>(),
	};
	(manager as unknown as { getDocument: () => Promise<unknown> }).getDocument = async () =>
		document;
	const ambiguousLink = link("ambiguous.pdf", 271);
	const key = pdfLinkKey(ambiguousLink);
	const noticeStart = notices.length;
	const companionRanges = [{ pageNumber: 1, itemIndex: 7, startOffset: 0, endOffset: 1 }];
	await refreshCompanions(manager);
	const cached = document.resolutions.get(key);
	assert.deepEqual(cached, {
		status: "ambiguous",
		firstMatch: { start: 0, end: 1, errors: 0, ranges: firstMatchRanges },
	});
	assert.deepEqual(adapter.painted.at(-1), companionRanges);
	assert.deepEqual(adapter.scrolled, []);
	assert.deepEqual(adapter.flashed, []);
	assert.deepEqual(notices.slice(noticeStart), []);
	const notice = "This link matches multiple locations. Showing first match.";
	for (let click = 1; click <= 2; click++) {
		await manager.open(ambiguousLink, undefined, {
			leaf: noteLeaf,
			sourcePath: "note.md",
		} as never);
		assert.deepEqual(adapter.scrolled, Array<number>(click).fill(17));
		assert.deepEqual(adapter.flashed, Array<FakeRange[]>(click).fill(firstMatchRanges));
		assert.deepEqual(adapter.target, firstMatchRanges);
		assert.deepEqual(adapter.painted.at(-1), companionRanges);
		assert.deepEqual(notices.slice(noticeStart), Array<string>(click).fill(notice));
		assert.strictEqual(document.resolutions.get(key), cached);
		assert.equal(document.resolutions.get(key)?.status, "ambiguous");
		const clearsAfterClick = adapter.targetClears;
		await refreshCompanions(manager);
		assert.deepEqual(adapter.scrolled, Array<number>(click).fill(17));
		assert.deepEqual(adapter.flashed, Array<FakeRange[]>(click).fill(firstMatchRanges));
		assert.deepEqual(adapter.target, firstMatchRanges);
		assert.deepEqual(adapter.painted.at(-1), companionRanges);
		assert.equal(adapter.targetClears, clearsAfterClick);
		assert.deepEqual(notices.slice(noticeStart), Array<string>(click).fill(notice));
		assert.strictEqual(document.resolutions.get(key), cached);
	}
	assert.equal(resolved.filter((exact) => exact === "passage 271").length, 1);
	manager.onunload();
	ambiguousSelectors.delete("passage 271");
	specialRanges.delete("passage 271");
}

// Starting a new click clears the former target immediately, even if the new
// selector is missing and therefore never earns a flash of its own.
{
	const { manager, leaves } = setup(["missing.pdf"]);
	const adapter = leaves[0]!.view.adapter;
	await manager.open(link("missing.pdf", 1));
	assert.equal(adapter.target.length, 1);
	let release!: () => void;
	leaves[0]!.beforeOpen = () =>
		new Promise<void>((resolve) => {
			release = resolve;
		});
	missingSelectors.add("passage 404");
	const clearsBeforeClick = adapter.targetClears;
	const noticeStart = notices.length;
	const navigation = manager.open(link("missing.pdf", 404));
	await Promise.resolve();
	assert(adapter.targetClears > clearsBeforeClick);
	assert.deepEqual(adapter.target, []);
	release();
	await navigation;
	assert.equal(adapter.flashed.length, 1);
	assert.deepEqual(adapter.scrolled, [1]);
	assert.equal(leaves[0]!.openedSubpaths.at(-1), "#page=1");
	assert.equal(notices.length, noticeStart + 1);
	assert(notices[noticeStart]!.includes("could not be uniquely located"));
	manager.onunload();
	missingSelectors.delete("passage 404");
}

// Resource-limited matching retains native page fallback without guessing or
// caching an incomplete answer, so a later click can retry the selector.
{
	limitedSelectors.add("passage 429");
	const { manager, leaves } = setup(["limited.pdf"]);
	const adapter = leaves[0]!.view.adapter;
	const document = { parsed: { text: "x" }, index: {}, resolutions: new Map() };
	(manager as unknown as { getDocument: () => Promise<unknown> }).getDocument = async () =>
		document;
	const limitedLink = { ...link("limited.pdf", 429), page: 9 };
	const noticeStart = notices.length;
	for (let click = 0; click < 2; click++) await manager.open(limitedLink);
	assert.deepEqual(leaves[0]!.openedSubpaths, ["#page=9", "#page=9"]);
	assert.deepEqual(adapter.scrolled, []);
	assert.deepEqual(adapter.flashed, []);
	assert.deepEqual(adapter.painted.at(-1), []);
	assert.equal(document.resolutions.size, 0);
	assert.equal(resolved.filter((exact) => exact === "passage 429").length, 2);
	assert.equal(notices.length, noticeStart + 2);
	assert(
		notices.slice(noticeStart).every((message) => message.includes("could not be uniquely")),
	);
	manager.onunload();
	limitedSelectors.delete("passage 429");
}

// A previous link already awaiting extraction must not flash or scroll after a
// newer click successfully resolves in a different PDF leaf.
{
	const { manager, leaves } = setup(["slow.pdf", "newer.pdf"]);
	let release!: (value: unknown) => void;
	let began!: () => void;
	const started = new Promise<void>((resolve) => {
		began = resolve;
	});
	(manager as unknown as { getDocument: (file: File) => Promise<unknown> }).getDocument = (
		file,
	) => {
		const document = { parsed: { text: "x" }, index: {}, resolutions: new Map() };
		if (file.path !== "slow.pdf") return Promise.resolve(document);
		began();
		return new Promise((resolve) => {
			release = resolve;
		});
	};
	const oldNavigation = manager.open(link("slow.pdf", 1));
	await started;
	await manager.open(link("newer.pdf", 2));
	assert.equal(leaves[1]!.view.adapter.flashed.length, 1);
	release({ parsed: { text: "x" }, index: {}, resolutions: new Map() });
	await oldNavigation;
	assert.deepEqual(leaves[0]!.view.adapter.flashed, []);
	assert.deepEqual(leaves[0]!.view.adapter.scrolled, []);
	manager.onunload();
	await Promise.resolve();
	assert.deepEqual(leaves[1]!.view.adapter.target, []);
}

// Unloading while extraction is in flight disposes the adapter, and a late
// result cannot resurrect a target or even call the disposed adapter's flash API.
{
	const { manager, leaves } = setup(["unloaded.pdf"]);
	let release!: (value: unknown) => void;
	let began!: () => void;
	const started = new Promise<void>((resolve) => {
		began = resolve;
	});
	(manager as unknown as { getDocument: () => Promise<unknown> }).getDocument = () => {
		began();
		return new Promise((resolve) => {
			release = resolve;
		});
	};
	const navigation = manager.open(link("unloaded.pdf", 1));
	await started;
	manager.onunload();
	await Promise.resolve();
	assert(leaves[0]!.view.adapter.destroyed);
	release({ parsed: { text: "x" }, index: {}, resolutions: new Map() });
	await navigation;
	assert.deepEqual(leaves[0]!.view.adapter.flashed, []);
	assert.deepEqual(leaves[0]!.view.adapter.target, []);
}

stdout.write("PDF reader manager lifecycle regressions passed\n");
