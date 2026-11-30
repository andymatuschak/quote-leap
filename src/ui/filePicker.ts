import { App, TFile, FuzzySuggestModal } from "obsidian";

/**
 * Modal for selecting a source document
 */
export class SourceFilePicker extends FuzzySuggestModal<TFile> {
	private onChoose: (file: TFile) => void;
	private fileFilter: (file: TFile) => boolean;

	constructor(app: App, onChoose: (file: TFile) => void, fileFilter?: (file: TFile) => boolean) {
		super(app);
		this.onChoose = onChoose;
		this.fileFilter = fileFilter || ((f) => f.extension === "txt");
		this.setPlaceholder("Select source document...");
	}

	getItems(): TFile[] {
		return this.app.vault.getFiles().filter(this.fileFilter);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onChoose(file);
	}
}
