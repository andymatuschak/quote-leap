import { Book, type Rendition } from "epubjs";
import type Contents from "epubjs/types/contents";
import type { NavItem } from "epubjs/types/navigation";
import type Section from "epubjs/types/section";
import { stat } from "fs/promises";
import { ItemView, Notice, type TAbstractFile, type TFile, WorkspaceLeaf } from "obsidian";
import { requireSupportedSourceSize } from "../utils/sourceLimits";
import { loadValidatedEpubArchive } from "../utils/epubArchiveLimits";
import {
	persistedEpubReaderState,
	persistedVaultEpubPath,
	type PersistedEpubReaderState,
} from "../utils/epubReaderState";
import { resolveVaultEpubPath } from "../utils/vaultEpubPath";
import { EpubLinkedQuoteManager } from "./epubLinkedQuoteManager";
import { SecureEpubIframeView } from "./secureEpubIframeView";
import { readBoundedRegularFile } from "../utils/boundedFileRead";
import { secureEpubContentDocument } from "../utils/epubContentSecurity";
import { startHighlightFade } from "./highlightFade";

export const EPUB_READER_VIEW_TYPE = "quote-leap-epub-reader-view";
const TRANSIENT_HIGHLIGHT_NAME = "quoteleap-target";

interface HighlightCapableWindow {
	Highlight?: new (...ranges: AbstractRange[]) => object;
	CSS?: {
		highlights?: {
			set(name: string, highlight: object): void;
			delete(name: string): boolean;
		};
	};
}

export interface TextQuoteSelector {
	exact: string;
	prefix?: string;
	suffix?: string;
}

async function epubRevision(path: string): Promise<string> {
	const file = await stat(path);
	if (!file.isFile()) throw new Error("Source is not a regular file");
	return JSON.stringify([file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs]);
}

export class EpubReaderView extends ItemView {
	private book: Book | null = null;
	private rendition: Rendition | null = null;
	private currentPath: string | null = null;
	private vaultBook: TFile | string | null = null;
	private loadedRevision: string | null = null;
	private pendingSelector: TextQuoteSelector | null = null;
	private currentChapterIndex: number = 0;
	private currentChapterHref?: string;
	private chapterLabelEl: HTMLElement | null = null;
	private prevBtn: HTMLButtonElement | null = null;
	private nextBtn: HTMLButtonElement | null = null;
	private linkedQuotes: EpubLinkedQuoteManager;
	private clearTransientHighlight: (() => void) | null = null;
	private spineItems: Section[] = [];
	private themeObserver: MutationObserver | null = null;
	private loadGeneration = 0;
	private navigationGeneration = 0;
	private closed = false;

	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
		this.linkedQuotes = new EpubLinkedQuoteManager(this, this.app, leaf);
	}

	getViewType(): string {
		return EPUB_READER_VIEW_TYPE;
	}

	getDisplayText(): string {
		if (this.currentPath) {
			const filename = this.currentPath.split("/").pop() || "E-book reader";
			// Remove .epub extension for cleaner display
			return filename.replace(/\.epub$/i, "");
		}
		return "E-book reader";
	}

	getIcon(): string {
		return "book-open";
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		this.linkedQuotes.registerEvents();
		this.registerVaultEvents();
		const container = this.contentEl;

		container.empty();
		container.addClass("quote-leap-epub-reader-container");

		const navEl = container.createDiv({ cls: "quote-leap-epub-nav-bar" });

		this.prevBtn = navEl.createEl("button", {
			cls: "quote-leap-epub-nav-btn",
			text: "Previous",
		});
		this.prevBtn.addEventListener("click", () => void this.goToAdjacentChapter(-1));

		this.chapterLabelEl = navEl.createSpan({ cls: "quote-leap-epub-chapter-label" });
		this.chapterLabelEl.textContent = "Chapter";
		this.chapterLabelEl.setAttribute("aria-live", "polite");

		this.nextBtn = navEl.createEl("button", {
			cls: "quote-leap-epub-nav-btn",
			text: "Next",
		});
		this.nextBtn.addEventListener("click", () => void this.goToAdjacentChapter(1));

		// Create reader element
		container.createDiv({ cls: "quote-leap-epub-reader" });

		this.themeObserver?.disconnect();
		this.themeObserver = new MutationObserver(() => this.applyThemeStyles());
		this.themeObserver.observe(this.containerEl.ownerDocument.body, {
			attributes: true,
			attributeFilter: ["class", "style"],
		});
	}

	async onClose(): Promise<void> {
		this.closed = true;
		this.loadGeneration++;
		this.beginNavigation();
		this.themeObserver?.disconnect();
		this.themeObserver = null;
		this.linkedQuotes.destroy();
		if (this.rendition) {
			this.rendition.destroy();
			this.rendition = null;
		}
		if (this.book) {
			this.book.destroy();
			this.book = null;
		}
		this.spineItems = [];
	}

	async setState(state: unknown, _result: unknown): Promise<void> {
		const vaultPath = persistedVaultEpubPath(state);
		this.vaultBook = vaultPath;
		this.linkedQuotes.setSourcePath(undefined);
		this.linkedQuotes.setSourceLeaf(null);
		if (!vaultPath) return;

		const resolvedPath = resolveVaultEpubPath(this.app.vault, vaultPath);
		if (!resolvedPath) {
			this.showReaderError("Couldn’t find this EPUB in the vault.");
			return;
		}
		await this.loadEpub(resolvedPath, vaultPath);
	}

	getState(): PersistedEpubReaderState {
		return persistedEpubReaderState(this.vaultBookPath);
	}

	isDisplayingEpub(epubPath: string): boolean {
		return this.currentPath === epubPath;
	}

	/** Open a local file while keeping link context out of persisted workspace state. */
	async openEpubFile(
		epubPath: string,
		vaultPath: string | null,
		selector: TextQuoteSelector | undefined,
		sourcePath: string | undefined,
		sourceLeaf: WorkspaceLeaf | null,
	): Promise<void> {
		this.linkedQuotes.setSourcePath(sourcePath);
		this.linkedQuotes.setSourceLeaf(sourceLeaf);
		await this.loadEpub(epubPath, vaultPath, selector);
	}

	/** Reuse this reader, reloading its book if the on-disk revision changed. */
	async navigateInLoadedBook(
		epubPath: string,
		selector: TextQuoteSelector | undefined,
		sourcePath: string | undefined,
		sourceLeaf: WorkspaceLeaf | null,
	): Promise<boolean> {
		if (this.closed || this.currentPath !== epubPath) return false;
		const navigation = this.beginNavigation(selector);
		const generation = this.loadGeneration;
		this.linkedQuotes.setSourcePath(sourcePath);
		this.linkedQuotes.setSourceLeaf(sourceLeaf);
		try {
			const revision = await epubRevision(epubPath).catch(() => null);
			if (!this.isCurrentNavigation(navigation, generation)) return true;
			if (!this.book || !this.rendition || !revision || revision !== this.loadedRevision) {
				await this.loadEpub(
					epubPath,
					this.vaultBookPath,
					selector,
					this.currentChapterHref,
				);
				return true;
			}
			await this.linkedQuotes.refreshNow();
			if (selector && this.isCurrentNavigation(navigation, generation))
				await this.navigateToSelector(selector, generation, navigation);
		} finally {
			if (this.isCurrentNavigation(navigation, generation)) this.pendingSelector = null;
		}
		return true;
	}

	private get vaultBookPath(): string | null {
		return typeof this.vaultBook === "string" ? this.vaultBook : (this.vaultBook?.path ?? null);
	}

	private registerVaultEvents(): void {
		const reload = (file: TAbstractFile) => {
			const vaultPath = this.vaultBookPath;
			if (!this.closed && vaultPath && file.path === vaultPath && this.currentPath)
				void this.loadEpub(
					this.currentPath,
					vaultPath,
					this.pendingSelector ?? undefined,
					this.currentChapterHref,
				);
		};
		this.registerEvent(this.app.vault.on("modify", reload));
		this.registerEvent(this.app.vault.on("create", reload));
		this.registerEvent(
			this.app.vault.on("rename", () => {
				const vaultPath = this.vaultBookPath;
				if (this.closed || !vaultPath || !this.currentPath) return;
				const path = resolveVaultEpubPath(this.app.vault, vaultPath);
				if (path && path !== this.currentPath) {
					void this.loadEpub(
						path,
						vaultPath,
						this.pendingSelector ?? undefined,
						this.currentChapterHref,
					);
					void this.app.workspace.requestSaveLayout();
				}
			}),
		);
	}

	private async loadEpub(
		epubPath: string,
		vaultPath: string | null,
		selector?: TextQuoteSelector,
		chapterHref?: string,
	): Promise<void> {
		const generation = ++this.loadGeneration;
		const navigation = this.beginNavigation(selector);

		// Clean up previous book
		this.linkedQuotes.unbindBook();
		if (this.rendition) {
			this.rendition.destroy();
			this.rendition = null;
		}
		if (this.book) {
			this.book.destroy();
			this.book = null;
		}
		this.spineItems = [];

		this.currentPath = epubPath;
		this.vaultBook = vaultPath ? (this.app.vault.getFileByPath(vaultPath) ?? vaultPath) : null;
		this.loadedRevision = null;
		this.currentChapterHref = chapterHref;
		let nextBook: Book | null = null;
		let nextRendition: Rendition | null = null;
		const nextSpineItems: Section[] = [];
		let adopted = false;

		try {
			const revision = await epubRevision(epubPath);
			if (!this.isCurrentLoad(generation)) return;
			const arrayBuffer = await readBoundedRegularFile(epubPath, requireSupportedSourceSize);
			if (!this.isCurrentLoad(generation)) return;
			await loadValidatedEpubArchive(arrayBuffer);
			if (!this.isCurrentLoad(generation)) return;

			// Create book from ArrayBuffer
			nextBook = new Book();
			nextBook.spine.hooks.content.register(secureEpubContentDocument);
			await nextBook.open(arrayBuffer);
			if (!this.isCurrentLoad(generation)) return;

			await nextBook.loaded.spine;
			nextBook.spine.each((item: Section) => nextSpineItems.push(item));
			if (!this.isCurrentLoad(generation)) return;

			const container = this.contentEl.querySelector<HTMLElement>(".quote-leap-epub-reader");
			if (!container) {
				return;
			}
			container.empty();

			// Create rendition with scrolled flow for better scrollability
			nextRendition = nextBook.renderTo(container, {
				width: "100%",
				height: "100%",
				spread: "none",
				flow: "scrolled-doc", // Render as scrollable document
				allowScriptedContent: false, // Disable scripts to avoid CSP issues
				view: SecureEpubIframeView,
			});
			nextRendition.hooks.content.register((contents: Contents) => {
				contents.document.defaultView?.frameElement?.setAttribute(
					"title",
					"E-book content",
				);
			});
			if (!this.isCurrentLoad(generation)) return;
			this.book = nextBook;
			this.rendition = nextRendition;
			this.spineItems = nextSpineItems;
			adopted = true;

			// Apply dark mode styles to match Obsidian theme
			this.applyThemeStyles();

			// Listen for navigation events (e.g., when user clicks internal links)
			nextRendition.on(
				"relocated",
				(location: { start: { href: string; index: number } }) => {
					if (this.isCurrentLoad(generation, nextBook, nextRendition)) {
						this.handleRelocated(location);
					}
				},
			);
			this.linkedQuotes.bindBook(nextBook, nextRendition, epubPath);

			// A citation takes precedence over retaining the previous chapter.
			if (selector) {
				await this.linkedQuotes.refreshNow();
				if (!this.isCurrentNavigation(navigation, generation)) return;
				if (await this.navigateToSelector(selector, generation, navigation)) {
					if (this.isCurrentNavigation(navigation, generation))
						this.loadedRevision = revision;
					return;
				}
			}
			if (!this.isCurrentNavigation(navigation, generation, nextBook, nextRendition)) return;
			const chapterIndex = nextSpineItems.findIndex((item) => item.href === chapterHref);
			this.currentChapterIndex = Math.max(0, chapterIndex);
			this.currentChapterHref = chapterIndex < 0 ? undefined : chapterHref;
			await nextRendition.display(this.currentChapterHref);
			if (!this.isCurrentNavigation(navigation, generation, nextBook, nextRendition)) return;
			this.loadedRevision = revision;
			this.updateChapterLabel();
			if (!selector) void this.linkedQuotes.refreshNow();
		} catch (error) {
			if (this.isCurrentLoad(generation)) {
				if (adopted) {
					this.linkedQuotes.unbindBook();
					if (this.rendition === nextRendition) this.rendition = null;
					if (this.book === nextBook) this.book = null;
					this.spineItems = [];
					nextRendition?.destroy();
					nextBook?.destroy();
					adopted = false;
					nextRendition = null;
					nextBook = null;
				}
				// Keep the UI concise while preserving the underlying local error for diagnosis.
				console.error("Quote Leap failed to open an EPUB.", error);
				this.showReaderError(
					"Couldn’t open this EPUB. Check that the file exists and is DRM-free.",
				);
				new Notice("Couldn’t open the book");
			}
		} finally {
			if (this.isCurrentNavigation(navigation, generation)) this.pendingSelector = null;
			if (!adopted) {
				nextRendition?.destroy();
				nextBook?.destroy();
			}
		}
	}

	private isCurrentLoad(
		generation: number,
		book?: Book | null,
		rendition?: Rendition | null,
	): boolean {
		return (
			!this.closed &&
			generation === this.loadGeneration &&
			(!book || book === this.book) &&
			(!rendition || rendition === this.rendition)
		);
	}

	private beginNavigation(selector?: TextQuoteSelector): number {
		this.clearTransientHighlight?.();
		this.pendingSelector = selector ?? null;
		return ++this.navigationGeneration;
	}

	private isCurrentNavigation(
		navigation: number,
		generation: number,
		book?: Book | null,
		rendition?: Rendition | null,
	): boolean {
		return (
			navigation === this.navigationGeneration &&
			this.isCurrentLoad(generation, book, rendition)
		);
	}

	private showReaderError(message: string): void {
		const reader = this.contentEl.querySelector<HTMLElement>(".quote-leap-epub-reader");
		if (!reader) return;
		reader.empty();
		reader.createDiv({ cls: "quote-leap-epub-reader-error", text: message });
	}

	async navigateToSelector(
		selector: TextQuoteSelector,
		generation = this.loadGeneration,
		navigation = this.beginNavigation(),
	): Promise<boolean> {
		const book = this.book;
		const rendition = this.rendition;
		const current = () => this.isCurrentNavigation(navigation, generation, book, rendition);
		if (!book || !rendition || !current()) {
			return false;
		}

		try {
			const cfi = await this.linkedQuotes.resolveSelector(selector);
			if (!cfi) {
				if (current()) {
					new Notice("Couldn’t find the linked passage in this book");
				}
				return false;
			}
			if (!current()) return false;
			await rendition.display(cfi);
			if (!current()) return false;
			this.updateChapterLabel();
			await this.waitForRenderAndHighlight(cfi, book, rendition, generation, navigation);
			return current();
		} catch {
			if (current()) {
				new Notice("Couldn’t navigate to the linked passage");
			}
			return false;
		}
	}

	private highlightAndScrollToCfi(cfi: string, rendition: Rendition): void {
		// Reuse the exact navigation result, including semantic body/endnote preference.
		// Re-matching the displayed section could select a different occurrence or tie.
		const range = rendition.getRange(cfi);
		const doc = range?.startContainer.ownerDocument;
		if (!range || !doc) return;
		const highlightWindow = doc.defaultView as unknown as HighlightCapableWindow | null;
		const registry = highlightWindow?.CSS?.highlights;
		const HighlightConstructor = highlightWindow?.Highlight;
		this.clearTransientHighlight?.();

		if (highlightWindow && registry && HighlightConstructor) {
			const timerWindow = this.containerEl.ownerDocument.defaultView ?? window;
			const style = doc.documentElement.style;
			style.setProperty("--quoteleap-target-opacity", "30%");
			registry.set(TRANSIENT_HIGHLIGHT_NAME, new HighlightConstructor(range));
			let timeoutHandle: number | null = null;
			let cancelFade: (() => void) | undefined;
			const cleanup = () => {
				if (timeoutHandle !== null) timerWindow.clearTimeout(timeoutHandle);
				cancelFade?.();
				registry.delete(TRANSIENT_HIGHLIGHT_NAME);
				style.removeProperty("--quoteleap-target-opacity");
				if (this.clearTransientHighlight === cleanup) {
					this.clearTransientHighlight = null;
				}
			};
			timeoutHandle = timerWindow.setTimeout(() => {
				cancelFade = startHighlightFade(
					timerWindow,
					(strength) =>
						style.setProperty("--quoteleap-target-opacity", `${30 * strength}%`),
					cleanup,
				);
			}, 1800);
			this.clearTransientHighlight = cleanup;
		}

		const startElement =
			range.startContainer.nodeType === 1
				? (range.startContainer as Element)
				: range.startContainer.parentElement;
		startElement?.scrollIntoView({ behavior: "instant", block: "center" });
	}

	/**
	 * Wait for the rendition to be fully rendered, then highlight text
	 */
	private async waitForRenderAndHighlight(
		cfi: string,
		book: Book,
		rendition: Rendition,
		generation: number,
		navigation: number,
	): Promise<void> {
		if (!this.isCurrentNavigation(navigation, generation, book, rendition)) return;

		// Wait for the 'rendered' event which fires when content is ready
		await new Promise<void>((resolve) => {
			const timerWindow = this.containerEl.ownerDocument.defaultView ?? window;
			const onRendered = () => {
				rendition.off("rendered", onRendered);
				resolve();
			};

			const contents = rendition.getContents() as unknown as Contents[];
			if (contents && Array.isArray(contents) && contents.length > 0) {
				// Content already available, but give DOM a moment to settle
				timerWindow.setTimeout(resolve, 100);
			} else {
				// Wait for rendered event
				rendition.on("rendered", onRendered);
				// Fallback timeout in case event doesn't fire
				timerWindow.setTimeout(() => {
					rendition.off("rendered", onRendered);
					resolve();
				}, 1000);
			}
		});

		// Now highlight the text
		if (this.isCurrentNavigation(navigation, generation, book, rendition)) {
			this.highlightAndScrollToCfi(cfi, rendition);
		}
	}

	private applyThemeStyles(): void {
		if (!this.rendition) return;
		const hostWindow = this.containerEl.ownerDocument.defaultView ?? window;
		const hostStyle = hostWindow.getComputedStyle(this.containerEl);
		const value = (property: string, fallback: string): string =>
			hostStyle.getPropertyValue(property).trim() || fallback;
		const isDark = this.containerEl.ownerDocument.body.classList.contains("theme-dark");
		const accent = value("--interactive-accent", "#7f6df2");
		const text = value("--text-normal", isDark ? "#dcddde" : "#1e1e1e");
		const background = value("--background-primary", isDark ? "#1e1e1e" : "#ffffff");
		const font = value("--font-text", "Georgia, serif");

		this.rendition.themes.default({
			":root": {
				"color-scheme": isDark ? "dark" : "light",
				"--quoteleap-accent": accent,
			},
			body: {
				"background-color": background,
				color: text,
				"font-family": font,
				"line-height": "1.35",
				"font-size": "17px",
				"max-width": "550px",
				margin: "0 auto !important",
			},
			"a, a:link, a:visited": { color: accent },
			[`::highlight(${TRANSIENT_HIGHLIGHT_NAME})`]: {
				"background-color":
					"color-mix(in srgb, var(--quoteleap-accent) var(--quoteleap-target-opacity, 30%), transparent)",
			},
			"h1, h2, h3, h4, h5, h6": { color: text },
			img: { "max-width": "100%" },
		});
	}

	/**
	 * Update the chapter label in the nav bar and button states
	 */
	private updateChapterLabel(): void {
		if (!this.book) return;

		const spineItems = this.spineItems;

		// Update button disabled states
		if (this.prevBtn) {
			this.prevBtn.disabled = this.currentChapterIndex <= 0;
		}
		if (this.nextBtn) {
			this.nextBtn.disabled = this.currentChapterIndex >= spineItems.length - 1;
		}

		if (!this.chapterLabelEl) return;

		const item = spineItems[this.currentChapterIndex];
		const itemHref = item?.href || "";

		// Try to find a title from the navigation TOC
		let label: string | null = null;

		if (this.book.navigation?.toc) {
			label = this.findTocLabel(this.book.navigation.toc, itemHref);
		}

		// Fallback: extract a readable name from the href
		if (!label && itemHref) {
			// Extract filename without extension and clean it up
			const filename =
				itemHref
					.split("/")
					.pop()
					?.replace(/\.x?html?$/i, "") || "";
			// Remove common prefixes like "001_", "c001_", etc.
			const cleaned = filename.replace(/^\d+_/, "").replace(/^[a-z]+\d*_/i, "");
			// Convert underscores to spaces and title case
			label = cleaned.replace(/_/g, " ").trim();
		}

		this.chapterLabelEl.textContent = label || "Unknown section";
	}

	/**
	 * Recursively search TOC for a label matching the given href
	 */
	private findTocLabel(tocItems: NavItem[], targetHref: string): string | null {
		for (const tocItem of tocItems) {
			const tocHref = (tocItem.href || "").split("#")[0];

			// Check various matching strategies
			if (tocHref && targetHref) {
				// Direct match
				if (
					targetHref === tocHref ||
					targetHref.endsWith(tocHref) ||
					tocHref.endsWith(targetHref)
				) {
					return tocItem.label || null;
				}
				// Match by filename only
				const tocFilename = tocHref.split("/").pop();
				const targetFilename = targetHref.split("/").pop();
				if (tocFilename && targetFilename && tocFilename === targetFilename) {
					return tocItem.label || null;
				}
			}

			// Check subitems recursively
			if (tocItem.subitems?.length) {
				const found = this.findTocLabel(tocItem.subitems, targetHref);
				if (found) return found;
			}
		}
		return null;
	}

	/**
	 * Handle relocation events (e.g., when user clicks internal links)
	 */
	private handleRelocated(location: { start: { href: string; index: number } }): void {
		if (!this.book) return;

		// Update current chapter index based on the new location
		const spineItems = this.spineItems;
		const newHref = location.start.href;
		this.currentChapterHref = newHref;

		// Try to find the spine index from the location
		if (typeof location.start.index === "number") {
			this.currentChapterIndex = location.start.index;
		} else {
			// Fallback: search spine items for matching href
			for (let i = 0; i < spineItems.length; i++) {
				const item = spineItems[i];
				if (item?.href && (item.href === newHref || newHref?.includes(item.href))) {
					this.currentChapterIndex = i;
					break;
				}
			}
		}

		// Update the UI
		this.updateChapterLabel();
	}

	/**
	 * Navigate to a specific chapter by index
	 */
	private async goToChapter(index: number): Promise<void> {
		if (!this.book || !this.rendition) return;

		const spineItems = this.spineItems;
		if (index < 0 || index >= spineItems.length) return;

		const item = spineItems[index];
		if (!item) return;

		const href = item.href;
		const generation = this.loadGeneration;
		const navigation = this.beginNavigation();
		const book = this.book;
		const rendition = this.rendition;
		await rendition.display(href);
		if (!this.isCurrentNavigation(navigation, generation, book, rendition)) return;
		this.currentChapterIndex = index;
		this.currentChapterHref = href;
		this.updateChapterLabel();
	}

	private async goToAdjacentChapter(offset: -1 | 1): Promise<void> {
		try {
			await this.goToChapter(this.currentChapterIndex + offset);
		} catch {
			new Notice("Couldn’t open that chapter.");
		}
	}
}
