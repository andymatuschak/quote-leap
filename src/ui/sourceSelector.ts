import { remote } from "electron";
import { extname } from "path";
import { Modal, App, Setting, TFile, Notice } from "obsidian";
import type { SourceDocument } from "../sources/types";
import { requireSupportedSourceSize, requireSupportedTextSourceSize } from "../utils/sourceLimits";
import { SourceFilePicker } from "./filePicker";
import { createTextFileSource } from "../sources/textFileSource";
import { createEpubSource } from "../sources/epub/epubSource";
import { readBoundedRegularFile } from "../utils/boundedFileRead";
import { createPdfSource } from "../sources/pdf/pdfSource";
import { loadObsidianPdfRuntime } from "../sources/pdf/obsidianPdfRuntime";

/**
 * Dialog result from Electron's showOpenDialog
 */
interface ElectronDialogResult {
	canceled: boolean;
	filePaths: string[];
}

/**
 * Open a native file dialog to select a file.
 */
async function openNativeFileDialog(options: {
	title?: string;
	filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
	const result: ElectronDialogResult = await remote.dialog.showOpenDialog({
		properties: ["openFile"],
		title: options.title ?? "Select file",
		filters: options.filters ?? [],
	});

	if (result.canceled || result.filePaths.length === 0) {
		return null;
	}

	return result.filePaths[0] ?? null;
}

/**
 * Unified modal for selecting source documents from either the vault or external files.
 */
export class SourceSelector extends Modal {
	private processAll: boolean;

	constructor(
		app: App,
		private readonly onChoose: (source: SourceDocument, processAll: boolean) => void,
		private readonly offerProcessAll = false,
	) {
		super(app);
		this.processAll = offerProcessAll;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h4", { text: "Select source document" });

		if (this.offerProcessAll) {
			const setting = new Setting(contentEl);
			const id = `quote-leap-process-all-${crypto.randomUUID()}`;
			setting.nameEl.createEl("label", {
				text: "Process all quotes in note",
				attr: { for: id },
			});
			const checkbox = setting.controlEl.createEl("input", {
				type: "checkbox",
				attr: { id },
			});
			checkbox.checked = this.processAll;
			checkbox.addEventListener("change", () => {
				this.processAll = checkbox.checked;
			});
		}

		const shownPaths = new Set<string>();
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			// Saved view state also identifies PDFs in tabs Obsidian hasn't loaded yet.
			const path = leaf.getViewState().state?.file;
			if (typeof path !== "string" || shownPaths.has(path)) continue;
			const file = this.app.vault.getFileByPath(path);
			if (file?.extension.toLowerCase() !== "pdf") continue;
			shownPaths.add(path);
			const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
			new Setting(contentEl)
				.setName(file.name)
				.setDesc(folder ? `Open PDF · ${folder}` : "Open PDF")
				.addButton((btn) =>
					btn.setButtonText("Use PDF").onClick(() => {
						this.close();
						void this.handleVaultFile(file);
					}),
				);
		}

		new Setting(contentEl)
			.setName("Choose file from vault")
			.setDesc("Select a book, PDF, Markdown, or plain-text source from your vault")
			.addButton((btn) =>
				btn.setButtonText("Browse vault").onClick(() => {
					this.close();
					this.openVaultFilePicker();
				}),
			);

		new Setting(contentEl)
			.setName("Choose file from system")
			.setDesc("Select a source file from elsewhere on your filesystem")
			.addButton((btn) =>
				btn.setButtonText("Browse system").onClick(() => {
					this.close();
					void this.openSystemFilePicker();
				}),
			);
	}

	private openVaultFilePicker(): void {
		new SourceFilePicker(
			this.app,
			(file: TFile) => {
				void this.handleVaultFile(file);
			},
			(file) => {
				const ext = file.extension.toLowerCase();
				return ext === "txt" || ext === "md" || ext === "epub" || ext === "pdf";
			},
		).open();
	}

	private async handleVaultFile(file: TFile): Promise<void> {
		try {
			const ext = file.extension.toLowerCase();
			if (ext === "epub" || ext === "pdf") {
				if (ext === "epub") requireSupportedSourceSize(file.stat.size);
				const content = await this.app.vault.readBinary(file);
				if (ext === "epub") requireSupportedSourceSize(content.byteLength);
				const source =
					ext === "epub"
						? await createEpubSource(file.path, content, "vault")
						: await this.readPdf(file.path, content, "vault");
				this.onChoose(source, this.processAll);
			} else {
				requireSupportedTextSourceSize(file.stat.size);
				const content = await this.app.vault.read(file);
				requireSupportedTextSourceSize(content.length);
				const source = createTextFileSource(file.path, content, "vault");
				this.onChoose(source, this.processAll);
			}
		} catch (error) {
			new Notice(
				`Failed to read file: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	private async openSystemFilePicker(): Promise<void> {
		try {
			const filePath = await openNativeFileDialog({
				title: "Select source file",
				filters: [{ name: "Source files", extensions: ["epub", "pdf", "txt", "md"] }],
			});

			if (!filePath) return;
			if (filePath.startsWith("\\\\") || filePath.startsWith("//")) {
				throw new Error("Network source paths are not supported");
			}

			const ext = extname(filePath).slice(1).toLowerCase();
			const requireSize =
				ext === "pdf"
					? undefined
					: ext === "epub"
						? requireSupportedSourceSize
						: requireSupportedTextSourceSize;
			const content = await readBoundedRegularFile(filePath, requireSize);

			if (ext === "epub") {
				requireSupportedSourceSize(content.byteLength);
				const source = await createEpubSource(filePath, content, "external");
				this.onChoose(source, this.processAll);
			} else if (ext === "pdf") {
				const source = await this.readPdf(filePath, content, "external");
				this.onChoose(source, this.processAll);
			} else {
				requireSupportedTextSourceSize(content.byteLength);
				const decoder = new TextDecoder("utf-8");
				const text = decoder.decode(content);
				const source = createTextFileSource(filePath, text, "external");
				this.onChoose(source, this.processAll);
			}
		} catch (error) {
			new Notice(
				`Failed to read file: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	private async readPdf(
		path: string,
		data: ArrayBuffer,
		location: "vault" | "external",
	): Promise<SourceDocument> {
		const notice = new Notice("Reading PDF…", 0);
		try {
			return await createPdfSource(path, data, location, await loadObsidianPdfRuntime());
		} finally {
			notice.hide();
		}
	}

	onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
	}
}
