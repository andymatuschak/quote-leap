import JSZip from "jszip";
import { requireSupportedSourceSize } from "./sourceLimits";

const MAX_EPUB_ENTRIES = 10_000;
const MAX_EPUB_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_EPUB_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_EPUB_COMPRESSION_RATIO = 1_000;
const MIN_RATIO_CHECK_BYTES = 1024 * 1024;
export const MAX_EPUB_TEXT_ENTRY_BYTES = 2 * 1024 * 1024;
export const MAX_EXTRACTED_EPUB_CHARACTERS = 5_000_000;

interface SizedZipEntry extends JSZip.JSZipObject {
	readonly _data?: {
		readonly compressedSize?: unknown;
		readonly uncompressedSize?: unknown;
	};
}

function entrySizes(entry: JSZip.JSZipObject): {
	compressedSize: number;
	uncompressedSize: number;
} {
	const data = (entry as SizedZipEntry)._data;
	const compressedSize = data?.compressedSize;
	const uncompressedSize = data?.uncompressedSize;
	if (
		typeof compressedSize !== "number" ||
		!Number.isSafeInteger(compressedSize) ||
		compressedSize < 0 ||
		typeof uncompressedSize !== "number" ||
		!Number.isSafeInteger(uncompressedSize) ||
		uncompressedSize < 0
	) {
		throw new Error("Invalid EPUB: archive entry sizes are unavailable");
	}
	return { compressedSize, uncompressedSize };
}

/** Validate central-directory metadata before any archive entry is decompressed. */
export function validateEpubArchive(zip: JSZip): void {
	const entries = Object.values(zip.files);
	if (entries.length > MAX_EPUB_ENTRIES) {
		throw new Error("EPUB contains too many archive entries");
	}

	let totalUncompressedSize = 0;
	for (const entry of entries) {
		if (entry.dir) continue;
		if (entry.name.length > 1_024) throw new Error("EPUB contains an invalid entry name");
		const { compressedSize, uncompressedSize } = entrySizes(entry);
		if (uncompressedSize > MAX_EPUB_ENTRY_BYTES) {
			throw new Error("EPUB contains an archive entry larger than 64 MB");
		}
		totalUncompressedSize += uncompressedSize;
		if (totalUncompressedSize > MAX_EPUB_TOTAL_BYTES) {
			throw new Error("EPUB expands beyond the 256 MB safety limit");
		}
		if (
			uncompressedSize >= MIN_RATIO_CHECK_BYTES &&
			(compressedSize === 0 || uncompressedSize / compressedSize > MAX_EPUB_COMPRESSION_RATIO)
		) {
			throw new Error("EPUB contains a suspiciously compressed archive entry");
		}
	}
}

/** Load an EPUB archive and preflight its central-directory sizes. */
export async function loadValidatedEpubArchive(data: ArrayBuffer): Promise<JSZip> {
	requireSupportedSourceSize(data.byteLength);
	const zip = await JSZip.loadAsync(data);
	validateEpubArchive(zip);
	return zip;
}

/** Decompress a bounded XML/XHTML entry and check its actual string length. */
export async function readBoundedEpubText(
	entry: JSZip.JSZipObject,
	label: string,
	maxBytes = MAX_EPUB_TEXT_ENTRY_BYTES,
): Promise<string> {
	if (entrySizes(entry).uncompressedSize > maxBytes) {
		throw new Error(`EPUB ${label} exceeds the text-entry safety limit`);
	}
	const text = await entry.async("text");
	if (text.length > maxBytes) {
		throw new Error(`EPUB ${label} exceeds the text-entry safety limit`);
	}
	return text;
}
