import { loadPdfJs } from "obsidian";
import type { PdfJsRuntime } from "./pdfParser";

/** Keep Obsidian's local auxiliary-asset paths isolated from the pure parser. */
export async function loadObsidianPdfRuntime(): Promise<PdfJsRuntime> {
	const runtime = (await loadPdfJs()) as PdfJsRuntime;
	if (!runtime || typeof runtime.getDocument !== "function") {
		throw new Error("Obsidian's PDF engine is unavailable. Please update Obsidian and retry.");
	}
	return {
		getDocument: (options) =>
			runtime.getDocument({
				...options,
				// These are packaged inside Obsidian, not remote font/CDN URLs.
				cMapUrl: "app://obsidian.md/lib/pdfjs/cmaps/",
				cMapPacked: true,
				standardFontDataUrl: "app://obsidian.md/lib/pdfjs/standard_fonts/",
			}),
	};
}
