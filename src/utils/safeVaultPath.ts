/** Return whether a decoded path names a file strictly inside an Obsidian vault. */
export function isSafeVaultRelativePath(path: string): boolean {
	if (!path || path.includes("\0") || path.includes("\\")) return false;
	if (path.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(path)) return false;

	return path.split("/").every((segment) => segment !== "." && segment !== "..");
}

/** Quote Leap only resolves EPUB files through its vault-path boundary. */
export function isSafeVaultEpubPath(path: string): boolean {
	return isSafeVaultRelativePath(path) && path.toLowerCase().endsWith(".epub");
}

/** Apply the same vault boundary to native PDF navigation. */
export function isSafeVaultPdfPath(path: string): boolean {
	return isSafeVaultRelativePath(path) && path.toLowerCase().endsWith(".pdf");
}
