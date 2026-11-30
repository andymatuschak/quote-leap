import { setTimeout as startDeadlineTimer, clearTimeout as clearDeadlineTimer } from "timers";
import { requireSupportedSourceSize } from "../../utils/sourceLimits";
import { reconstructPdfText, type PdfTextItem, type PdfTextPage } from "./pdfText";
import { normalizePdfItems } from "./pdfGeometry";

/** The small, version-tolerant part of Obsidian's bundled PDF.js that we use. */
export interface PdfJsRuntime {
	getDocument(options: {
		data: Uint8Array;
		isEvalSupported: false;
		disableFontFace: true;
		useSystemFonts: false;
		useWorkerFetch: false;
		verbosity: 0;
		cMapUrl?: string;
		cMapPacked?: true;
		standardFontDataUrl?: string;
	}): {
		promise: Promise<{
			numPages: number;
			getPage(pageNumber: number): Promise<{
				getViewport(options: { scale: number }): {
					width: number;
					height: number;
					transform: number[];
				};
				streamTextContent(options: { disableNormalization: true }): ReadableStream<{
					items: (PdfTextItem | { type: string })[];
				}>;
				cleanup(): void;
			}>;
		}>;
		destroy(): Promise<void>;
	};
}

export type ParsedPdf = ReturnType<typeof reconstructPdfText>;

const MAX_PAGES = 2_000;
const MAX_TEXT_CHARACTERS = 5_000_000;
const MAX_TEXT_ITEMS = 500_000;
const MAX_PAGE_ITEMS = 20_000;

/** Extract locally, without evaluating PDF code or installing another PDF worker. */
export async function parsePdf(
	data: ArrayBuffer,
	runtime: PdfJsRuntime,
	timeoutMs = 60_000,
): Promise<ParsedPdf> {
	requireSupportedSourceSize(data.byteLength);
	if (!runtime || typeof runtime.getDocument !== "function") {
		throw new Error("Obsidian's PDF engine is unavailable. Please update Obsidian and retry.");
	}
	const task = runtime.getDocument({
		// PDF.js transfers this buffer to its worker. Don't detach the caller's data.
		data: new Uint8Array(data.slice(0)),
		isEvalSupported: false,
		disableFontFace: true,
		useSystemFonts: false,
		useWorkerFetch: false,
		verbosity: 0,
	});
	let destruction: Promise<void> | undefined;
	const destroy = (): Promise<void> => (destruction ??= task.destroy());
	// A worker deadline is not tied to any particular Obsidian/popout window.
	let timer: ReturnType<typeof startDeadlineTimer> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = startDeadlineTimer(() => {
			reject(new Error("PDF extraction took too long. Try a smaller or simplified PDF."));
			void destroy().catch(() => {});
		}, timeoutMs);
	});
	const extract = async (): Promise<ParsedPdf> => {
		const document = await task.promise;
		if (document.numPages > MAX_PAGES) {
			throw new Error("PDFs with more than 2,000 pages are not supported");
		}
		const pages: PdfTextPage[] = [];
		let characters = 0;
		let itemCount = 0;
		for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
			const page = await document.getPage(pageNumber);
			try {
				// Obsidian's native text layer uses unnormalized strings. Keeping these
				// exact offsets is essential for selection links, especially ligatures.
				const reader = page.streamTextContent({ disableNormalization: true }).getReader();
				const items: PdfTextItem[] = [];
				try {
					while (true) {
						const chunk = await reader.read();
						if (chunk.done) break;
						for (const item of chunk.value.items) {
							if (!("str" in item)) continue;
							characters += item.str.length;
							itemCount++;
							if (
								characters > MAX_TEXT_CHARACTERS ||
								itemCount > MAX_TEXT_ITEMS ||
								items.length >= MAX_PAGE_ITEMS
							) {
								throw new Error("PDF text exceeds the extraction safety limit");
							}
							items.push(item);
						}
					}
				} finally {
					// Cancellation also releases worker-side stream buffers on a limit failure.
					await reader.cancel().catch(() => {});
					reader.releaseLock();
				}
				const viewport = page.getViewport({ scale: 1 });
				pages.push({
					pageNumber,
					width: viewport.width,
					height: viewport.height,
					items: normalizePdfItems(items, viewport),
				});
			} finally {
				page.cleanup();
			}
		}
		const parsed = reconstructPdfText(pages);
		if (!parsed.text.trim()) {
			throw new Error("This PDF has no searchable text. Run OCR on a copy, then try again.");
		}
		return parsed;
	};
	try {
		const result = await Promise.race([extract(), timeout]);
		clearDeadlineTimer(timer);
		await destroy();
		return result;
	} catch (error) {
		if (error instanceof Error && error.name === "PasswordException") {
			throw new Error("Password-protected PDFs are not supported. Choose an unlocked copy.");
		}
		if (error instanceof Error && error.name === "InvalidPDFException") {
			throw new Error("This file is not a readable PDF. It may be damaged or incomplete.");
		}
		throw error;
	} finally {
		clearDeadlineTimer(timer);
		// Preserve the original parse error if the failing worker also rejects cleanup.
		await destroy().catch(() => {});
	}
}
