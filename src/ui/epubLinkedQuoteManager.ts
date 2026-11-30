import { type Book, type Rendition } from "epubjs";
import type Section from "epubjs/types/section";
import { App, Component, MarkdownView, TFile, WorkspaceLeaf } from "obsidian";
import {
	candidateTextQuoteMatches,
	createDomTextIndex,
	createTextQuoteIndex,
	domRangeFromOffsets,
} from "../utils/fuzzyTextQuoteAnchor";
import type { ParsedEpubLink, TextQuoteSelectorFragment } from "../utils/epubLinkParser";
import {
	collectSelectorsForEpub,
	LINKED_QUOTE_ANNOTATION_CLASS,
	reconcileLinkedQuoteAnnotations,
} from "../utils/linkedEpubQuotes";
import {
	cacheCleanSelectorResolutions,
	isSupportedLinkedEpubSelector,
	linkedEpubContentPriority,
	type LinkedEpubCandidate,
	LinkedEpubResolutionBudget,
	MAX_LINKED_EPUB_MATCH_CANDIDATES,
	textQuoteSelectorKey,
	uniqueBestLinkedEpubCandidate,
} from "../utils/linkedEpubResolution";
import { findElementByLocalName } from "../utils/xml";
import { resolveVaultEpubPath } from "../utils/vaultEpubPath";

interface SelectorResolutionResult {
	readonly resolved: Map<string, string>;
	readonly cleanKeys: Set<string>;
}

/**
 * Keeps persistent EPUB annotations in sync with blockquote links in the
 * Markdown pane displayed beside the reader.
 */
export class EpubLinkedQuoteManager {
	private book: Book | null = null;
	private rendition: Rendition | null = null;
	private epubPath: string | null = null;
	private sourceLeaf: WorkspaceLeaf | null = null;
	// A file's path follows Obsidian renames, including parent-folder moves.
	private sourceNote: TFile | string | null = null;
	private selectorCfiCache = new Map<string, string | null>();
	private activeCfis = new Set<string>();
	private refreshGeneration = 0;
	private refreshTimer: number | null = null;
	private eventsRegistered = false;

	constructor(
		private owner: Component,
		private app: App,
		private readerLeaf: WorkspaceLeaf,
	) {}

	private get sourcePath(): string | null {
		return typeof this.sourceNote === "string"
			? this.sourceNote
			: (this.sourceNote?.path ?? null);
	}

	registerEvents(): void {
		if (this.eventsRegistered) return;
		this.eventsRegistered = true;

		this.owner.registerEvent(
			this.app.workspace.on("quick-preview", (file) => {
				const companionPath = this.findCompanionMarkdownView()?.file?.path;
				if (file.path !== companionPath && file.path !== this.sourcePath) return;
				this.scheduleRefresh();
			}),
		);

		this.owner.registerEvent(this.app.workspace.on("file-open", () => this.scheduleRefresh()));
		this.owner.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.scheduleRefresh()),
		);
		this.owner.registerEvent(
			this.app.workspace.on("layout-change", () => this.scheduleRefresh()),
		);
		this.owner.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (
					file instanceof TFile &&
					file.extension === "md" &&
					file.path === this.sourcePath
				) {
					this.scheduleRefresh();
				}
			}),
		);
		this.owner.registerEvent(this.app.vault.on("rename", () => this.scheduleRefresh()));
	}

	setSourcePath(path: string | undefined): void {
		this.sourceNote = path ? (this.app.vault.getFileByPath(path) ?? path) : null;
		this.scheduleRefresh(0);
	}

	setSourceLeaf(leaf: WorkspaceLeaf | null): void {
		this.sourceLeaf = leaf;
		if (leaf?.view instanceof MarkdownView) {
			this.sourceNote = leaf.view.file ?? this.sourceNote;
		}
		this.scheduleRefresh(0);
	}

	bindBook(book: Book, rendition: Rendition, epubPath: string): void {
		this.unbindBook();
		this.book = book;
		this.rendition = rendition;
		this.epubPath = epubPath;
	}

	unbindBook(): void {
		this.refreshGeneration++;
		this.syncAnnotations(new Set());
		this.book = null;
		this.rendition = null;
		this.epubPath = null;
		this.selectorCfiCache.clear();
	}

	destroy(): void {
		if (this.refreshTimer !== null) {
			(this.readerLeaf.view.containerEl.ownerDocument.defaultView ?? window).clearTimeout(
				this.refreshTimer,
			);
			this.refreshTimer = null;
		}
		this.unbindBook();
	}

	async resolveSelector(selector: TextQuoteSelectorFragment): Promise<string | undefined> {
		if (!isSupportedLinkedEpubSelector(selector)) return undefined;
		const key = textQuoteSelectorKey(selector);
		if (this.selectorCfiCache.has(key)) {
			return this.selectorCfiCache.get(key) ?? undefined;
		}

		const book = this.book;
		if (!book) return undefined;
		// Companion/layout refreshes must not cancel an explicit link navigation.
		// Only replacing the book makes this selector resolution obsolete.
		const result = await this.resolveSelectorsToCfis(
			book,
			[selector],
			() => book === this.book,
		);
		if (book !== this.book) return undefined;

		cacheCleanSelectorResolutions(
			this.selectorCfiCache,
			[selector],
			result.resolved,
			result.cleanKeys,
		);
		return this.selectorCfiCache.get(key) ?? undefined;
	}

	scheduleRefresh(delay = 200): void {
		const timerWindow = this.readerLeaf.view.containerEl.ownerDocument.defaultView ?? window;
		if (this.refreshTimer !== null) timerWindow.clearTimeout(this.refreshTimer);
		this.refreshTimer = timerWindow.setTimeout(() => {
			this.refreshTimer = null;
			void this.refreshNow();
		}, delay);
	}

	async refreshNow(): Promise<void> {
		// Explicit navigation already requested this refresh; do not let its queued
		// source-context refresh cancel the same scan on the next event-loop turn.
		if (this.refreshTimer !== null) {
			(this.readerLeaf.view.containerEl.ownerDocument.defaultView ?? window).clearTimeout(
				this.refreshTimer,
			);
			this.refreshTimer = null;
		}
		const generation = ++this.refreshGeneration;
		const book = this.book;
		const rendition = this.rendition;
		const epubPath = this.epubPath;
		if (!book || !rendition || !epubPath) {
			this.syncAnnotations(new Set());
			return;
		}

		const sourceView = this.findCompanionMarkdownView();
		const sourceFile = sourceView?.file;
		if (!sourceView || !sourceFile) {
			this.syncAnnotations(new Set());
			return;
		}

		this.sourceLeaf = sourceView.leaf;
		this.sourceNote = sourceFile;
		const markdown = sourceView.getViewData();
		const { selectors } = collectSelectorsForEpub(markdown, epubPath, (link) =>
			this.resolveLinkPath(link),
		);
		const unresolved = selectors.filter(
			(selector) => !this.selectorCfiCache.has(textQuoteSelectorKey(selector)),
		);
		const result = await this.resolveSelectorsToCfis(
			book,
			unresolved,
			() => generation === this.refreshGeneration && book === this.book,
		);
		if (generation !== this.refreshGeneration || book !== this.book) return;

		cacheCleanSelectorResolutions(
			this.selectorCfiCache,
			unresolved,
			result.resolved,
			result.cleanKeys,
		);

		const desiredCfis = new Set<string>();
		for (const selector of selectors) {
			const cfi = this.selectorCfiCache.get(textQuoteSelectorKey(selector));
			if (cfi) desiredCfis.add(cfi);
		}
		this.syncAnnotations(desiredCfis);
	}

	private findCompanionMarkdownView(): MarkdownView | null {
		if (
			this.sourceLeaf?.view instanceof MarkdownView &&
			this.sourceLeaf.view.containerEl.isShown() &&
			(!this.sourcePath || this.sourceLeaf.view.file?.path === this.sourcePath)
		) {
			return this.sourceLeaf.view;
		}
		if (!this.sourcePath) return null;

		let match: MarkdownView | null = null;
		this.app.workspace.iterateRootLeaves((leaf) => {
			if (
				!match &&
				leaf.view instanceof MarkdownView &&
				leaf.view.containerEl.isShown() &&
				leaf.view.file?.path === this.sourcePath
			) {
				match = leaf.view;
			}
		});
		return match;
	}

	private resolveLinkPath(link: ParsedEpubLink): string | null {
		if (link.isVaultPath) return resolveVaultEpubPath(this.app.vault, link.epubPath);
		return link.epubPath;
	}

	private async resolveSelectorsToCfis(
		book: Book,
		selectors: TextQuoteSelectorFragment[],
		isCurrent: () => boolean,
	): Promise<SelectorResolutionResult> {
		const selectorsByKey = new Map(
			selectors.map((selector) => [textQuoteSelectorKey(selector), selector]),
		);
		const candidates = new Map<string, LinkedEpubCandidate[]>();
		const cleanKeys = new Set(selectorsByKey.keys());
		const budget = new LinkedEpubResolutionBudget();
		if (selectorsByKey.size === 0) return { resolved: new Map(), cleanKeys };

		await book.loaded.spine;
		const sections: Section[] = [];
		book.spine.each((section: Section) => sections.push(section));
		const timerWindow = this.readerLeaf.view.containerEl.ownerDocument.defaultView ?? window;
		let lastYield = timerWindow.performance.now();
		let completeScan = true;

		sectionLoop: for (const section of sections) {
			if (!isCurrent()) {
				completeScan = false;
				break;
			}
			const wasLoaded = Boolean(section.contents);

			try {
				// epub.js returns a promise here, despite its bundled declaration saying
				// that Section.load() returns a Document synchronously.
				const loaded = await Promise.resolve(section.load(book.load.bind(book)));
				if (!isCurrent()) {
					completeScan = false;
					break;
				}
				const body = findElementByLocalName(loaded, "body");
				// Spine resources such as SVG covers legitimately have no HTML body.
				if (!body) continue;

				const domIndex = createDomTextIndex(body);
				if (!budget.consumeSection(domIndex.text.length)) {
					completeScan = false;
					break;
				}
				const textIndex = createTextQuoteIndex(domIndex.text);
				for (const [key, selector] of selectorsByKey) {
					if (!cleanKeys.has(key)) continue;
					if (!budget.consumeMatch(domIndex.text.length, selector.exact.length)) {
						completeScan = false;
						break sectionLoop;
					}
					try {
						const matches = candidateTextQuoteMatches(textIndex, selector, {
							maxCandidates: MAX_LINKED_EPUB_MATCH_CANDIDATES,
						});
						const current = candidates.get(key) ?? [];
						if (current.length + matches.length > MAX_LINKED_EPUB_MATCH_CANDIDATES) {
							cleanKeys.delete(key);
							candidates.delete(key);
							continue;
						}
						for (const match of matches) {
							const range = domRangeFromOffsets(domIndex, match.start, match.end);
							if (!range)
								throw new Error("Unable to map text-quote match to EPUB range");
							current.push({
								cfi: section.cfiFromRange(range),
								score: match.score,
								contentPriority: linkedEpubContentPriority(section.linear, range),
							});
						}
						if (current.length > 0) candidates.set(key, current);
					} catch {
						// An error makes a negative or earlier candidate non-definitive.
						cleanKeys.delete(key);
						candidates.delete(key);
					}

					if (timerWindow.performance.now() - lastYield >= 16) {
						await new Promise<void>((resolve) => timerWindow.setTimeout(resolve, 0));
						lastYield = timerWindow.performance.now();
						if (!isCurrent()) {
							completeScan = false;
							break sectionLoop;
						}
					}
				}
			} catch {
				// A malformed section could contain a better or only occurrence.
				cleanKeys.clear();
				completeScan = false;
				break;
			} finally {
				if (!wasLoaded) section.unload();
			}
		}

		if (!completeScan) cleanKeys.clear();
		const resolved = new Map<string, string>();
		for (const [key, matches] of candidates) {
			if (!cleanKeys.has(key)) continue;
			const winner = uniqueBestLinkedEpubCandidate(matches);
			if (winner) resolved.set(key, winner.cfi);
		}
		return { resolved, cleanKeys };
	}

	private syncAnnotations(desired: ReadonlySet<string>): void {
		const rendition = this.rendition;
		if (!rendition) {
			this.activeCfis.clear();
			return;
		}

		this.activeCfis = reconcileLinkedQuoteAnnotations(
			{
				add: (cfi) => {
					try {
						rendition.annotations.highlight(
							cfi,
							{},
							undefined,
							LINKED_QUOTE_ANNOTATION_CLASS,
						);
						return true;
					} catch {
						return false;
					}
				},
				remove: (cfi) => {
					try {
						rendition.annotations.remove(cfi, "highlight");
						return true;
					} catch {
						return false;
					}
				},
			},
			this.activeCfis,
			desired,
		);
	}
}
