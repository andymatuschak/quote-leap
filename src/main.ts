import { MarkdownView, Notice, Plugin, type PaneType, WorkspaceLeaf } from "obsidian";
import { registerCommands } from "./commands";
import {
	createSourceLinkHandler,
	handleReadingViewSourceLinks,
	type SourceLinkOrigin,
} from "./extensions/sourceLinkHandler";
import { PdfReaderManager } from "./ui/pdfReaderManager";
import { failedQuoteHighlighter } from "./extensions/failedQuoteHighlighter";
import { quoteDirectiveAction } from "./extensions/quoteDirectiveAction";
import { EpubReaderView, EPUB_READER_VIEW_TYPE } from "./ui/epubReaderView";
import { persistedEpubReaderState, persistedVaultEpubPath } from "./utils/epubReaderState";
import { createTextQuoteIndex, resolveTextQuote } from "./utils/fuzzyTextQuoteAnchor";
import type { ParsedMarkdownLink } from "./utils/markdownLinkParser";
import { requireSupportedTextSourceSize } from "./utils/sourceLimits";
import { resolveVaultEpubPath } from "./utils/vaultEpubPath";

export default class QuoteLeapPlugin extends Plugin {
	private pdfReaders!: PdfReaderManager;
	private markdownNavigation = 0;
	onload(): void {
		registerCommands(this);

		this.registerView(EPUB_READER_VIEW_TYPE, (leaf) => new EpubReaderView(leaf));

		this.pdfReaders = this.addChild(new PdfReaderManager(this.app));
		this.registerEditorExtension(createSourceLinkHandler(this.sourceLinkHandlerConfig()));
		this.registerMarkdownPostProcessor((element, context) => {
			handleReadingViewSourceLinks(element, context, this.sourceLinkHandlerConfig());
		});

		this.registerEditorExtension(failedQuoteHighlighter);
		this.registerEditorExtension(quoteDirectiveAction);
	}

	/**
	 * Find an existing leaf showing the given EPUB
	 */
	private findExistingEpubLeaf(epubPath: string): WorkspaceLeaf | null {
		const leaves = this.app.workspace.getLeavesOfType(EPUB_READER_VIEW_TYPE);
		for (const leaf of leaves) {
			if (leaf.view instanceof EpubReaderView && leaf.view.isDisplayingEpub(epubPath)) {
				return leaf;
			}

			const vaultPath = persistedVaultEpubPath(leaf.getViewState().state);
			if (vaultPath && resolveVaultEpubPath(this.app.vault, vaultPath) === epubPath)
				return leaf;
		}
		return null;
	}

	async openEpubInView(
		epubPath: string,
		selector?: { exact: string; prefix?: string; suffix?: string },
		newLeaf?: PaneType | boolean,
		isVaultPath?: boolean,
		origin?: SourceLinkOrigin,
	): Promise<void> {
		const vaultPath = isVaultPath ? epubPath : null;
		let resolvedPath = epubPath;
		if (vaultPath) {
			const resolvedVaultPath = resolveVaultEpubPath(this.app.vault, vaultPath);
			if (!resolvedVaultPath) {
				new Notice("Couldn’t open the book from the vault");
				return;
			}
			resolvedPath = resolvedVaultPath;
		}

		let leaf: WorkspaceLeaf;

		if (newLeaf) {
			leaf = this.app.workspace.getLeaf(newLeaf);
		} else {
			// Default: Try to reuse existing leaf showing this EPUB
			const existingLeaf = this.findExistingEpubLeaf(resolvedPath);
			if (existingLeaf) {
				leaf = existingLeaf;
			} else {
				// No existing leaf - open in split (first time opening this EPUB)
				leaf = this.app.workspace.getLeaf("split", "vertical");
			}
		}

		if (!newLeaf) {
			await this.app.workspace.revealLeaf(leaf);
			await leaf.loadIfDeferred();
			if (
				leaf.view instanceof EpubReaderView &&
				(await leaf.view.navigateInLoadedBook(
					resolvedPath,
					selector,
					origin?.sourcePath,
					origin?.leaf ?? null,
				))
			) {
				return;
			}
		}

		await leaf.setViewState({
			type: EPUB_READER_VIEW_TYPE,
			state: persistedEpubReaderState(vaultPath),
		});
		await leaf.loadIfDeferred();
		if (leaf.view instanceof EpubReaderView) {
			if (vaultPath) {
				await leaf.view.navigateInLoadedBook(
					resolvedPath,
					selector,
					origin?.sourcePath,
					origin?.leaf ?? null,
				);
			} else {
				await leaf.view.openEpubFile(
					resolvedPath,
					null,
					selector,
					origin?.sourcePath,
					origin?.leaf ?? null,
				);
			}
		}

		await this.app.workspace.revealLeaf(leaf);
	}

	private async openMarkdownCitation(
		link: ParsedMarkdownLink,
		newLeaf?: PaneType,
	): Promise<void> {
		const file = this.app.vault.getFileByPath(link.markdownPath);
		if (!file) throw new Error("Couldn’t find the cited Markdown note in this vault");
		const navigation = ++this.markdownNavigation;
		const existing = newLeaf
			? undefined
			: this.app.workspace
					.getLeavesOfType("markdown")
					.find((leaf) => leaf.getViewState().state?.file === file.path);
		const leaf = existing ?? this.app.workspace.getLeaf(newLeaf ?? "split");
		const viewState = { mode: "source", source: false };
		await leaf.loadIfDeferred();
		if (navigation !== this.markdownNavigation) return;
		const current = leaf.view;
		if (current instanceof MarkdownView && current.file?.path === file.path) {
			const state = leaf.getViewState();
			if (state.state?.mode !== "source" || state.state.source !== false) {
				await leaf.setViewState({ ...state, state: { ...state.state, ...viewState } });
			}
		} else {
			await leaf.openFile(file, { state: viewState });
		}
		if (navigation !== this.markdownNavigation) return;
		await this.app.workspace.revealLeaf(leaf);
		if (navigation !== this.markdownNavigation) return;
		const view = leaf.view;
		if (
			!(view instanceof MarkdownView) ||
			view.file?.path !== file.path ||
			view.getMode() !== "source"
		) {
			throw new Error("Couldn’t open the cited note for passage navigation");
		}
		requireSupportedTextSourceSize(file.stat.size);
		const text = view.editor.getValue();
		requireSupportedTextSourceSize(text.length);
		const result = resolveTextQuote(createTextQuoteIndex(text), link.selector);
		if (result.status !== "resolved") {
			new Notice(
				result.status === "ambiguous"
					? "Several passages match this citation"
					: "Couldn’t find the quoted passage in this note",
			);
			return;
		}
		const from = view.editor.offsetToPos(result.match.start);
		const to = view.editor.offsetToPos(result.match.end);
		view.editor.setSelection(from, to);
		view.editor.scrollIntoView({ from, to }, true);
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	private sourceLinkHandlerConfig(): Parameters<typeof createSourceLinkHandler>[0] {
		return {
			openMarkdownInView: (link, newLeaf) => {
				void this.openMarkdownCitation(link, newLeaf).catch((error: unknown) => {
					new Notice(
						error instanceof Error
							? error.message
							: "Couldn’t open the Markdown citation",
					);
				});
			},
			openEpubInView: (epubPath, selector, newLeaf, isVaultPath, origin) => {
				void this.openEpubInView(epubPath, selector, newLeaf, isVaultPath, origin);
			},
			openPdfInView: (link, newLeaf, origin) => {
				void this.pdfReaders.open(link, newLeaf, origin).catch((error: unknown) => {
					new Notice(
						error instanceof Error ? error.message : "Couldn’t open the PDF citation",
					);
				});
			},
		};
	}
}
