// Isolate Obsidian mocks from the rest of the test suite.
import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process, { stdout } from "node:process";
import { mock } from "bun:test";
import type { App, Component, WorkspaceLeaf } from "obsidian";
import { Contents, Rendition, type Book } from "epubjs";
import EpubIframeView from "epubjs/lib/managers/views/iframe";
import { DOMParser } from "linkedom";
import { anchorTextQuoteToRange } from "../../src/utils/fuzzyTextQuoteAnchor";
import { SecureEpubIframeView } from "../../src/ui/secureEpubIframeView";

class VaultFile {
	constructor(public path: string) {}
	get extension() {
		return this.path.split(".").at(-1);
	}
}

class VaultAdapter {
	getFullPath(path: string) {
		return join(fixtureDir, path);
	}
}

class Markdown {
	visible = true;
	file = new VaultFile("notes.md");
	containerEl = { isShown: () => this.visible };
	getViewData() {
		return "";
	}
}
const notices: string[] = [];
const fixtureDir = mkdtempSync(join(tmpdir(), "quote-leap-epub-reader-"));
process.once("exit", () => rmSync(fixtureDir, { recursive: true, force: true }));
const testBookPath = join(fixtureDir, "book.epub");
const vaultBookPath = join(fixtureDir, "novel.epub");
const externalBookPath = join(fixtureDir, "external.epub");
for (const path of [testBookPath, vaultBookPath, externalBookPath])
	writeFileSync(path, Uint8Array.of(1));

function replaceBookBytes(path: string): void {
	const replacement = join(fixtureDir, "replacement.epub");
	writeFileSync(replacement, Uint8Array.of(2));
	renameSync(replacement, path);
}

const original = statSync(testBookPath);
const testRevision = JSON.stringify([
	original.dev,
	original.ino,
	original.size,
	original.mtimeMs,
	original.ctimeMs,
]);

class ReaderTestBook {
	revision = 0;
	destroyed = false;
	displays: (string | undefined)[] = [];
	loaded = { spine: Promise.resolve() };
	spine = {
		hooks: { content: { register() {} } },
		each(callback: (section: { href: string }) => void) {
			callback({ href: "first.xhtml" });
			callback({ href: "second.xhtml" });
		},
	};
	async open(bytes: ArrayBuffer) {
		this.revision = new Uint8Array(bytes)[0]!;
	}
	renderTo() {
		return {
			hooks: { content: { register() {} } },
			on() {},
			display: async (location?: string) => {
				this.displays.push(location);
			},
			getContents: () => [{}],
			destroy() {},
		};
	}
	destroy() {
		this.destroyed = true;
	}
}

await mock.module("epubjs", () => ({ Book: ReaderTestBook, Contents, Rendition }));
await mock.module("../../src/utils/epubArchiveLimits", () => ({
	loadValidatedEpubArchive: async () => {},
}));
await mock.module("obsidian", () => ({
	ItemView: class {},
	Component: class {},
	MarkdownView: Markdown,
	TFile: VaultFile,
	WorkspaceLeaf: class {},
	FileSystemAdapter: VaultAdapter,
	Notice: class {
		constructor(message: string) {
			notices.push(message);
		}
	},
}));
const { EpubReaderView } = await import("../../src/ui/epubReaderView");
const { EpubLinkedQuoteManager } = await import("../../src/ui/epubLinkedQuoteManager");

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((complete) => {
		resolve = complete;
	});
	return { promise, resolve };
}

function clock() {
	let nextId = 0;
	const timers = new Map<number, () => void>();
	return {
		timers,
		performance: { now: () => 0 },
		setTimeout(callback: () => void) {
			timers.set(++nextId, callback);
			return nextId;
		},
		clearTimeout(id: number) {
			timers.delete(id);
		},
		runPending() {
			for (const [id, callback] of [...timers]) {
				if (timers.delete(id)) callback();
			}
		},
	};
}

async function settle() {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

interface ReaderHarness {
	loadGeneration: number;
	navigationGeneration: number;
	clearTransientHighlight: (() => void) | null;
	currentChapterHref?: string;
	book: ReaderTestBook;
	linkedQuotes: {
		refreshNow(): Promise<void>;
		resolveSelector(selector: { exact: string }): Promise<string | undefined>;
	};
	rendition: {
		display(cfi: string): Promise<void>;
		getRange(cfi: string): Range | undefined;
	};
	navigateInLoadedBook(path: string, selector?: { exact: string }): Promise<boolean>;
	openEpubFile(path: string, vaultPath: string | null): Promise<void>;
	loadEpub(path: string, vaultPath: string | null): Promise<void>;
	registerVaultEvents(): void;
	getState(): { epubPath?: string; isVaultPath?: true };
	navigateToSelector(selector: { exact: string }): Promise<boolean>;
	waitForRenderAndHighlight(cfi: string): Promise<void>;
	highlightAndScrollToCfi(cfi: string, rendition: unknown): void;
}

function readerFixture() {
	const timer = clock();
	const displayed: string[] = [];
	const flashed: string[] = [];
	const reader = Object.create(EpubReaderView.prototype) as ReaderHarness;
	Object.assign(reader, {
		currentPath: testBookPath,
		loadedRevision: testRevision,
		closed: false,
		loadGeneration: 1,
		navigationGeneration: 0,
		book: { destroy() {} },
		containerEl: { ownerDocument: { defaultView: timer } },
		rendition: {
			display: async (cfi: string) => {
				displayed.push(cfi);
			},
			getContents: () => [{}],
			getRange: () => undefined,
			destroy() {},
		},
		linkedQuotes: {
			setSourcePath() {},
			setSourceLeaf() {},
			bindBook() {},
			unbindBook() {},
			refreshNow: () => Promise.resolve(),
			resolveSelector: (selector: { exact: string }) => Promise.resolve(selector.exact),
		},
		updateChapterLabel() {},
		applyThemeStyles() {},
		contentEl: { querySelector: () => ({ empty() {} }) },
		highlightAndScrollToCfi(cfi: string) {
			flashed.push(cfi);
		},
	});
	return { reader, timer, displayed, flashed };
}

// A saved revision reloads in the same reader, preserving the displayed chapter.
{
	const { reader } = readerFixture();
	const callbacks = new Map<string, (file: VaultFile) => void>();
	const file = new VaultFile("novel.epub");
	let saveRequests = 0;
	Object.assign(reader, {
		app: {
			workspace: {
				requestSaveLayout: () => saveRequests++,
			},
			vault: {
				adapter: new VaultAdapter(),
				getFileByPath: () => file,
				getAbstractFileByPath: () => file,
				on: (name: string, callback: (file: VaultFile) => void) =>
					callbacks.set(name, callback),
			},
		},
		registerEvent() {},
	});
	const loads: Promise<void>[] = [];
	const originalLoad = reader.loadEpub.bind(reader);
	reader.loadEpub = (...args) => {
		const load = originalLoad(...args);
		loads.push(load);
		return load;
	};
	reader.registerVaultEvents();
	await reader.openEpubFile(vaultBookPath, file.path);
	const original = reader.book;
	assert.equal(original.revision, 1);
	assert.equal(await reader.navigateInLoadedBook(vaultBookPath), true);
	assert.equal(reader.book, original);
	reader.currentChapterHref = "second.xhtml";
	replaceBookBytes(vaultBookPath);
	callbacks.get("modify")!(file);
	await loads.at(-1);
	assert.equal(original.destroyed, true);
	assert.equal(reader.book.revision, 2);
	assert.deepEqual(reader.book.displays, ["second.xhtml"]);

	const renamedPath = join(fixtureDir, "renamed.epub");
	renameSync(vaultBookPath, renamedPath);
	file.path = "renamed.epub";
	callbacks.get("rename")!(file);
	await loads.at(-1);
	assert.equal(saveRequests, 1);
	assert.deepEqual(reader.getState(), { epubPath: "renamed.epub", isVaultPath: true });
	assert.deepEqual(reader.book.displays, ["second.xhtml"]);
	assert.equal(await reader.navigateInLoadedBook(renamedPath), true);
	assert.equal(await reader.navigateInLoadedBook(vaultBookPath), false);
}

// A click catches a same-path external EPUB replacement without a vault event.
{
	const { reader, flashed } = readerFixture();
	await reader.openEpubFile(externalBookPath, null);
	const original = reader.book;
	replaceBookBytes(externalBookPath);
	reader.waitForRenderAndHighlight = async (cfi) => {
		flashed.push(cfi);
	};
	assert.equal(await reader.navigateInLoadedBook(externalBookPath, { exact: "new-cfi" }), true);
	assert.equal(original.destroyed, true);
	assert.equal(reader.book.revision, 2);
	assert.deepEqual(reader.book.displays, ["new-cfi"]);
	assert.deepEqual(flashed, ["new-cfi"]);
}

// A stale companion scan must not start its navigation after a newer click.
{
	const { reader, timer, displayed, flashed } = readerFixture();
	const firstScan = deferred<void>();
	const firstScanStarted = deferred<void>();
	const latestResolutionStarted = deferred<void>();
	let scans = 0;
	reader.linkedQuotes.refreshNow = () => {
		if (++scans !== 1) return Promise.resolve();
		firstScanStarted.resolve();
		return firstScan.promise;
	};
	reader.linkedQuotes.resolveSelector = async (selector) => {
		latestResolutionStarted.resolve();
		return selector.exact;
	};
	const old = reader.navigateInLoadedBook(testBookPath, { exact: "old" });
	await firstScanStarted.promise;
	const latest = reader.navigateInLoadedBook(testBookPath, { exact: "latest" });
	await latestResolutionStarted.promise;
	await settle();
	timer.runPending();
	await latest;
	firstScan.resolve();
	await old;
	assert.deepEqual(displayed, ["latest"]);
	assert.deepEqual(flashed, ["latest"]);
}

// A stale selector resolution must neither display nor show a failure notice.
{
	const { reader, timer, displayed, flashed } = readerFixture();
	const firstResolution = deferred<string | undefined>();
	reader.linkedQuotes.resolveSelector = (selector) =>
		selector.exact === "old" ? firstResolution.promise : Promise.resolve(selector.exact);
	const old = reader.navigateToSelector({ exact: "old" });
	const latest = reader.navigateToSelector({ exact: "latest" });
	await settle();
	timer.runPending();
	assert.equal(await latest, true);
	firstResolution.resolve(undefined);
	assert.equal(await old, false);
	assert.deepEqual(displayed, ["latest"]);
	assert.deepEqual(flashed, ["latest"]);
	assert.deepEqual(notices, []);
}

// A display already in flight cannot restart the old flash when it settles.
{
	const { reader, timer, flashed } = readerFixture();
	const firstDisplay = deferred<void>();
	reader.rendition.display = (cfi) => (cfi === "old" ? firstDisplay.promise : Promise.resolve());
	const old = reader.navigateToSelector({ exact: "old" });
	await settle();
	const latest = reader.navigateToSelector({ exact: "latest" });
	await settle();
	timer.runPending();
	await latest;
	firstDisplay.resolve();
	assert.equal(await old, false);
	assert.deepEqual(flashed, ["latest"]);
}

// Render waits also belong to the click, not merely to the loaded book.
{
	const { reader, timer, flashed } = readerFixture();
	const old = reader.navigateToSelector({ exact: "old" });
	await settle();
	let cleared = 0;
	reader.clearTransientHighlight = () => {
		cleared++;
	};
	const latest = reader.navigateToSelector({ exact: "latest" });
	assert.equal(cleared, 1, "A new click immediately clears the previous emphasis");
	await settle();
	timer.runPending();
	assert.deepEqual(await Promise.all([old, latest]), [false, true]);
	assert.deepEqual(flashed, ["latest"]);
}

// A book replacement invalidates the old render wait, even without another click.
{
	const { reader, timer, flashed } = readerFixture();
	const navigation = reader.navigateToSelector({ exact: "old book" });
	await settle();
	reader.loadGeneration++;
	timer.runPending();
	assert.equal(await navigation, false);
	assert.deepEqual(flashed, []);
}

// Identical body/endnote text is intentionally ambiguous to the plain matcher.
// The already-resolved CFI remains authoritative for the flash and centering.
{
	// Mixing src iframe/Contents with the public lib Rendition makes getRange
	// pass incompatible EpubCFI instances across the two implementations.
	assert.equal(Object.getPrototypeOf(SecureEpubIframeView.prototype), EpubIframeView.prototype);
	const doc = new DOMParser().parseFromString(
		'<html><head></head><body><section epub:type="bodymatter"><p>Here is the repeated passage.</p></section><aside epub:type="endnote"><p>Here is the repeated passage.</p></aside></body></html>',
		"text/html",
	) as unknown as Document;
	assert.equal(
		anchorTextQuoteToRange(doc.body, { exact: "Here is the repeated passage." }),
		null,
	);
	const bodyPassage = doc.querySelector("section p")!;
	let scrolled = 0;
	bodyPassage.scrollIntoView = () => {
		scrolled++;
	};
	const target = {
		startContainer: bodyPassage.firstChild,
		setStart(node: Node, offset: number) {
			assert.equal(node, bodyPassage.firstChild);
			assert.equal(offset, 0);
		},
		setEnd(node: Node, offset: number) {
			assert.equal(node, bodyPassage.firstChild);
			assert.equal(offset, bodyPassage.textContent!.length);
		},
	} as unknown as Range;
	doc.createRange = () => target;
	const registry = new Map<string, unknown>();
	const capturedRanges: unknown[] = [];
	Object.defineProperty(doc.defaultView, "CSS", { value: { highlights: registry } });
	Object.defineProperty(doc.defaultView, "Highlight", {
		value: class {
			constructor(range: unknown) {
				capturedRanges.push(range);
			}
		},
	});
	const { reader } = readerFixture();
	const content = Object.create(Contents.prototype) as Contents;
	content.document = doc;
	const rendition = Object.assign(Object.create(Rendition.prototype) as Rendition, {
		manager: { visible: () => [{ index: 0, contents: content }] },
	});
	const cfi = `epubcfi(/6/2!/4/2/2,/1:0,/1:${bodyPassage.textContent!.length})`;
	const actual = EpubReaderView.prototype as unknown as ReaderHarness;
	actual.highlightAndScrollToCfi.call(reader, cfi, rendition);
	assert.deepEqual(capturedRanges, [target]);
	assert.equal(scrolled, 1);
	assert.equal(registry.size, 1);
	reader.clearTransientHighlight?.();
	assert.equal(registry.size, 0);
}

// The companion must actually be visible; tab/layout changes update annotations.
{
	const timer = clock();
	const subscriptions = new Map<string, () => void>();
	const first = new Markdown();
	const second = new Markdown();
	second.file = first.file;
	second.visible = false;
	const leaves = [{ view: first }, { view: second }];
	const app = {
		workspace: {
			on(event: string, callback: () => void) {
				subscriptions.set(event, callback);
			},
			iterateRootLeaves(callback: (leaf: unknown) => void) {
				leaves.forEach(callback);
			},
		},
		vault: {
			on(event: string, callback: () => void) {
				subscriptions.set(event, callback);
			},
			getFileByPath: (path: string) => (first.file.path === path ? first.file : null),
		},
	} as unknown as App;
	const owner = { registerEvent() {} } as unknown as Component;
	const readerLeaf = {
		view: { containerEl: { ownerDocument: { defaultView: timer } } },
	} as unknown as WorkspaceLeaf;
	const manager = new EpubLinkedQuoteManager(owner, app, readerLeaf);
	const harness = manager as unknown as {
		findCompanionMarkdownView(): Markdown | null;
		activeCfis: Set<string>;
	};
	manager.registerEvents();
	manager.setSourceLeaf(leaves[0] as unknown as WorkspaceLeaf);
	assert.equal(harness.findCompanionMarkdownView(), first);
	first.file.path = "renamed.md";
	subscriptions.get("rename")!();
	assert.equal(harness.findCompanionMarkdownView(), first);
	first.visible = false;
	assert.equal(harness.findCompanionMarkdownView(), null);
	second.visible = true;
	assert.equal(harness.findCompanionMarkdownView(), second);
	manager.setSourcePath("renamed.md");
	manager.setSourceLeaf(null);
	second.file.path = "moved/renamed.md";
	subscriptions.get("rename")!();
	assert.equal(harness.findCompanionMarkdownView(), second);
	second.visible = false;
	const removed: string[] = [];
	manager.bindBook(
		{} as Book,
		{
			annotations: { remove: (cfi: string) => removed.push(cfi) },
		} as unknown as Rendition,
		"book.epub",
	);
	harness.activeCfis.add("old-highlight");
	assert(subscriptions.has("active-leaf-change"));
	assert(subscriptions.has("layout-change"));
	subscriptions.get("layout-change")!();
	timer.runPending();
	await settle();
	assert.deepEqual(removed, ["old-highlight"]);
	manager.scheduleRefresh(0);
	assert.equal(timer.timers.size, 1);
	await manager.refreshNow();
	assert.equal(timer.timers.size, 0, "An explicit refresh consumes its pending duplicate");
	manager.destroy();
}

// A layout refresh can obsolete companion annotations, but not an explicit
// selector scan in the same book. Replacing that book must still cancel it.
{
	const timer = clock();
	const owner = { registerEvent() {} } as unknown as Component;
	const readerLeaf = {
		view: { containerEl: { ownerDocument: { defaultView: timer } } },
	} as unknown as WorkspaceLeaf;
	const manager = new EpubLinkedQuoteManager(owner, {} as App, readerLeaf);
	const doc = new DOMParser().parseFromString(
		"<html><body><p>The first linked passage.</p><p>The second linked passage.</p></body></html>",
		"text/html",
	) as unknown as Document;
	doc.createRange = () =>
		({
			commonAncestorContainer: doc.body,
			setStart() {},
			setEnd() {},
		}) as unknown as Range;
	let load = deferred<Document>();
	const section = {
		contents: doc,
		linear: true,
		load: () => load.promise,
		cfiFromRange: () => "resolved-cfi",
	};
	const book = {
		load() {},
		loaded: { spine: Promise.resolve() },
		spine: { each: (callback: (item: unknown) => void) => callback(section) },
	} as unknown as Book;
	manager.bindBook(book, {} as Rendition, "book.epub");
	const navigation = manager.resolveSelector({ exact: "The first linked passage." });
	await settle();
	await manager.refreshNow();
	load.resolve(doc);
	assert.equal(await navigation, "resolved-cfi");
	load = deferred<Document>();
	const stale = manager.resolveSelector({ exact: "The second linked passage." });
	await settle();
	manager.unbindBook();
	load.resolve(doc);
	assert.equal(await stale, undefined);
	load = deferred<Document>();
	manager.bindBook(
		{
			...book,
			spine: {
				each: (callback: (item: unknown) => void) =>
					callback({ ...section, cfiFromRange: () => "new-cfi" }),
			},
		} as unknown as Book,
		{} as Rendition,
		"book.epub",
	);
	load.resolve(doc);
	assert.equal(
		await manager.resolveSelector({ exact: "The first linked passage." }),
		"new-cfi",
		"A same-path replacement resolves the selector against the new book",
	);
	manager.destroy();
}

stdout.write("EPUB reader lifecycle regressions passed\n");
