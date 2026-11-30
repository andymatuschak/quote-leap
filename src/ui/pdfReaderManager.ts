import {
	App,
	Component,
	MarkdownView,
	Notice,
	TFile,
	type PaneType,
	type WorkspaceLeaf,
} from "obsidian";
import type { SourceLinkOrigin } from "../extensions/sourceLinkHandler";
import { loadObsidianPdfRuntime } from "../sources/pdf/obsidianPdfRuntime";
import { parsePdf } from "../sources/pdf/pdfParser";
import {
	createPdfAnchorIndex,
	legacyPdfSelectionRanges,
	resolvePdfSelector,
	type PdfTextRange,
} from "../sources/pdf/pdfAnchors";
import { collectLinkedPdfQuotes, pdfLinkKey } from "../utils/linkedPdfQuotes";
import type { ParsedPdfLink } from "../utils/pdfLinkParser";
import { RevisionCache } from "../utils/revisionCache";
import { requireSupportedSourceSize } from "../utils/sourceLimits";
import { NativePdfAdapter } from "./nativePdfAdapter";

type AnchorIndex = ReturnType<typeof createPdfAnchorIndex>;
type Resolution = ReturnType<typeof resolvePdfSelector>;
interface CachedPdf {
	index: AnchorIndex;
	parsed: Awaited<ReturnType<typeof parsePdf>>;
	resolutions: Map<string, Resolution>;
}
interface PdfSession {
	leaf: WorkspaceLeaf;
	file: TFile;
	view: WorkspaceLeaf["view"];
	viewer: unknown;
	origin: SourceLinkOrigin;
	adapter: Promise<NativePdfAdapter | null>;
	generation: number;
	lastWarning?: string;
	pendingNavigation?: ParsedPdfLink;
}

function revision(file: TFile): string {
	return JSON.stringify([file.path, file.stat.mtime, file.stat.size]);
}

/** Native navigation and companion annotations share one cached text resolver. */
export class PdfReaderManager extends Component {
	private sessions = new Map<WorkspaceLeaf, PdfSession>();
	private documents = new RevisionCache<CachedPdf>();
	private timer?: number;
	private disposed = false;
	private lastMarkdownLeaf: WorkspaceLeaf | undefined;
	private navigationGeneration = 0;
	private openingLeaves = new Map<string, WorkspaceLeaf>();
	private extractionQueue: Promise<unknown> = Promise.resolve();

	constructor(private app: App) {
		super();
	}

	onload(): void {
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf?.view instanceof MarkdownView) this.lastMarkdownLeaf = leaf;
				this.scheduleRefresh();
			}),
		);
		const layoutChanged = () => {
			this.pruneSessions();
			this.scheduleRefresh();
		};
		this.registerEvent(this.app.workspace.on("layout-change", layoutChanged));
		this.registerEvent(this.app.workspace.on("file-open", layoutChanged));
		this.registerEvent(this.app.workspace.on("editor-change", () => this.scheduleRefresh()));
		this.registerEvent(this.app.workspace.on("quick-preview", () => this.scheduleRefresh()));
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
					this.documents.clear();
					for (const session of this.sessions.values()) {
						if (session.file === file) this.removeSession(session);
					}
				}
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				this.documents.clear();
				for (const session of this.sessions.values()) {
					if (session.origin.sourcePath === oldPath)
						session.origin.sourcePath = file.path;
				}
				this.pruneSessions();
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", () => {
				this.documents.clear();
				this.scheduleRefresh();
			}),
		);
		this.app.workspace.onLayoutReady(() => this.scheduleRefresh());
	}

	onunload(): void {
		this.disposed = true;
		this.navigationGeneration++;
		window.clearTimeout(this.timer);
		for (const session of this.sessions.values()) this.removeSession(session);
		this.documents.clear();
	}

	async open(
		link: ParsedPdfLink,
		newLeaf?: PaneType | boolean,
		origin?: SourceLinkOrigin,
	): Promise<void> {
		if (!link.isVaultPath) return;
		const file = this.resolveFile(link, origin?.sourcePath);
		if (!file) throw new Error("Couldn’t find the cited PDF in this vault");
		const navigation = ++this.navigationGeneration;
		for (const session of this.sessions.values()) {
			session.generation++;
			session.pendingNavigation = undefined;
			void session.adapter.then((adapter) => {
				adapter?.cancelScroll();
				adapter?.clearTarget();
			});
		}
		const existing =
			this.openingLeaves.get(file.path) ??
			this.app.workspace
				.getLeavesOfType("pdf")
				.find((leaf) => this.fileForLeaf(leaf) === file);
		const leaf = newLeaf
			? this.app.workspace.getLeaf(newLeaf)
			: (existing ?? this.app.workspace.getLeaf("split", "vertical"));
		// A page hint remains useful with the plugin disabled or anchoring unavailable.
		const subpath =
			`#page=${link.page ?? 1}` +
			(link.selection && !link.selector ? `&selection=${link.selection.join(",")}` : "");
		this.openingLeaves.set(file.path, leaf);
		try {
			await leaf.openFile(file, { eState: { subpath } });
		} finally {
			if (this.openingLeaves.get(file.path) === leaf) this.openingLeaves.delete(file.path);
		}
		if (this.disposed || navigation !== this.navigationGeneration) return;
		await this.app.workspace.revealLeaf(leaf);
		if (this.disposed || navigation !== this.navigationGeneration) return;
		await leaf.loadIfDeferred();
		if (this.disposed || navigation !== this.navigationGeneration) return;
		const session = this.ensureSession(leaf, file);
		session.origin = origin ?? this.defaultOrigin(leaf);
		session.pendingNavigation = link;
		// A scheduled layout refresh must not race this explicit navigation.
		window.clearTimeout(this.timer);
		this.timer = undefined;
		await this.refreshSession(session);
	}

	private resolveFile(link: ParsedPdfLink, sourcePath = ""): TFile | null {
		if (!link.isVaultPath) return null;
		const file =
			this.app.metadataCache.getFirstLinkpathDest(link.pdfPath, sourcePath) ??
			this.app.vault.getFileByPath(link.pdfPath);
		return file instanceof TFile && file.extension.toLowerCase() === "pdf" ? file : null;
	}

	private fileForLeaf(leaf: WorkspaceLeaf): TFile | null {
		const path: unknown = leaf.getViewState().state?.file;
		return typeof path === "string" ? this.app.vault.getFileByPath(path) : null;
	}

	private defaultOrigin(reader: WorkspaceLeaf): SourceLinkOrigin {
		let leaf = this.lastMarkdownLeaf;
		if (!(leaf?.view instanceof MarkdownView) || leaf === reader) {
			leaf = this.app.workspace
				.getLeavesOfType("markdown")
				.find((candidate) => candidate !== reader && candidate.view.containerEl.isShown());
		}
		return leaf?.view instanceof MarkdownView ? { leaf, sourcePath: leaf.view.file?.path } : {};
	}

	private companion(session: PdfSession): MarkdownView | null {
		const { leaf, sourcePath } = session.origin;
		if (
			leaf?.view instanceof MarkdownView &&
			leaf.view.containerEl.isShown() &&
			(!sourcePath || leaf.view.file?.path === sourcePath)
		)
			return leaf.view;
		if (!sourcePath) return null;
		const match = this.app.workspace
			.getLeavesOfType("markdown")
			.find(
				(candidate) =>
					candidate.view instanceof MarkdownView &&
					candidate.view.file?.path === sourcePath &&
					candidate.view.containerEl.isShown(),
			);
		return match?.view instanceof MarkdownView ? match.view : null;
	}

	private ensureSession(leaf: WorkspaceLeaf, file: TFile): PdfSession {
		const existing = this.sessions.get(leaf);
		const viewer = (leaf.view as unknown as { viewer?: unknown }).viewer;
		if (existing?.file === file && existing.view === leaf.view && existing.viewer === viewer)
			return existing;
		if (existing) this.removeSession(existing);
		const session: PdfSession = {
			leaf,
			file,
			view: leaf.view,
			viewer,
			origin: existing?.origin ?? this.defaultOrigin(leaf),
			adapter: NativePdfAdapter.create(leaf.view),
			generation: 0,
		};
		this.sessions.set(leaf, session);
		return session;
	}

	private removeSession(session: PdfSession): void {
		session.generation++;
		this.sessions.delete(session.leaf);
		void session.adapter.then((adapter) => adapter?.destroy());
	}

	private scheduleRefresh(): void {
		if (this.disposed) return;
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			this.pruneSessions();
			for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
				if (!leaf.view.containerEl.isShown()) continue;
				const file = this.fileForLeaf(leaf);
				if (file) void this.refreshSession(this.ensureSession(leaf, file));
			}
		}, 200);
	}

	private pruneSessions(): void {
		const leaves = new Set(this.app.workspace.getLeavesOfType("pdf"));
		for (const session of this.sessions.values()) {
			if (
				!leaves.has(session.leaf) ||
				this.fileForLeaf(session.leaf) !== session.file ||
				session.leaf.view !== session.view
			)
				this.removeSession(session);
		}
	}

	private getDocument(file: TFile): Promise<CachedPdf> {
		const key = revision(file);
		return this.documents.get(key, () => {
			const pending = this.extractionQueue
				.catch(() => {})
				.then(async () => {
					if (this.disposed) throw new Error("Quote Leap was unloaded");
					requireSupportedSourceSize(file.stat.size);
					const data = await this.app.vault.readBinary(file);
					const parsed = await parsePdf(data, await loadObsidianPdfRuntime());
					if (key !== revision(file))
						throw new Error("The PDF changed while it was being read. Please retry.");
					return { parsed, index: createPdfAnchorIndex(parsed), resolutions: new Map() };
				});
			this.extractionQueue = pending;
			return pending;
		});
	}

	private async refreshSession(session: PdfSession): Promise<void> {
		const navigate = session.pendingNavigation;
		const generation = ++session.generation;
		const current = () =>
			!this.disposed &&
			session.generation === generation &&
			this.sessions.get(session.leaf) === session &&
			this.fileForLeaf(session.leaf) === session.file;
		try {
			const adapter = await session.adapter;
			if (!current()) return;
			if (!adapter) {
				session.pendingNavigation = undefined;
				if (navigate)
					new Notice(
						"PDF text highlighting is unavailable in this Obsidian version; opened the page instead.",
					);
				return;
			}
			const companion = this.companion(session);
			const { links, truncated } = companion
				? collectLinkedPdfQuotes(
						companion.getViewData(),
						session.file.path,
						(link) => this.resolveFile(link, companion.file?.path)?.path ?? null,
					)
				: { links: [], truncated: false };
			if (navigate) {
				const duplicate = links.findIndex(
					(link) => pdfLinkKey(link) === pdfLinkKey(navigate),
				);
				if (duplicate >= 0) links.splice(duplicate, 1);
				links.unshift(navigate);
			}
			if (!links.length) {
				adapter.setRanges([]);
				return;
			}
			const document = await this.getDocument(session.file);
			if (!current()) return;
			const ranges: PdfTextRange[] = [];
			let navigationRanges: PdfTextRange[] = [];
			let ambiguousNavigation = false;
			let unresolved = 0;
			let work = 0;
			for (const link of links) {
				if (!current()) return;
				const key = pdfLinkKey(link);
				let result = document.resolutions.get(key);
				if (!result) {
					work += document.parsed.text.length;
					if (work > 32_000_000) {
						unresolved++;
						continue;
					}
					if (link.selector) {
						result = resolvePdfSelector(document.index, link.selector);
					} else {
						const legacy =
							link.selection && link.page
								? legacyPdfSelectionRanges(
										document.parsed,
										link.page,
										link.selection,
									)
								: [];
						result = legacy.length
							? { status: "resolved", start: 0, end: 0, ranges: legacy, errors: 0 }
							: { status: "missing" };
					}
					if (result.status !== "limited") document.resolutions.set(key, result);
				}
				if (result.status === "resolved") {
					ranges.push(...result.ranges);
					if (navigate && key === pdfLinkKey(navigate)) navigationRanges = result.ranges;
				} else if (result.status === "ambiguous") {
					// A click previews the first tied passage without treating the link
					// as resolved for automatic companion-note highlights.
					if (navigate && key === pdfLinkKey(navigate)) {
						navigationRanges = result.firstMatch.ranges;
						ambiguousNavigation = true;
					}
				} else unresolved++;
				// Resolve many citations cooperatively, never on every page repaint.
				await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
			}
			if (!current()) return;
			adapter.setRanges(ranges);
			if (navigate && navigationRanges[0]) {
				adapter.scrollTo(navigationRanges[0]);
				adapter.flashTarget(navigationRanges);
				if (ambiguousNavigation)
					new Notice("This link matches multiple locations. Showing first match.");
			}
			session.pendingNavigation = undefined;
			const warning =
				unresolved || truncated
					? `${unresolved ? `${unresolved} PDF citation${unresolved === 1 ? "" : "s"} could not be uniquely located. ` : ""}${truncated ? "Only the first 100 linked PDF quotes are highlighted. " : ""}Unresolved passages are not highlighted.`
					: "";
			if (warning && (navigate || warning !== session.lastWarning)) new Notice(warning);
			session.lastWarning = warning;
		} catch (error) {
			if (!current()) return;
			session.pendingNavigation = undefined;
			void session.adapter.then((adapter) => adapter?.setRanges([]));
			const warning =
				error instanceof Error ? error.message : "Couldn’t highlight the linked PDF quotes";
			if (navigate || warning !== session.lastWarning) new Notice(warning);
			session.lastWarning = warning;
		}
	}
}
