import { isSafeVaultEpubPath } from "./safeVaultPath";

export interface PersistedEpubReaderState {
	epubPath?: string;
	isVaultPath?: true;
	[key: string]: unknown;
}

/** Persist only the vault-relative identity of a book, never transient link data. */
export function persistedEpubReaderState(vaultPath: string | null): PersistedEpubReaderState {
	if (!vaultPath || !isSafeVaultEpubPath(vaultPath)) return {};
	return { epubPath: vaultPath, isVaultPath: true };
}

/** Accept only the intentionally persisted, vault-relative reader state shape. */
export function persistedVaultEpubPath(state: unknown): string | null {
	if (!state || typeof state !== "object") return null;
	const candidate = state as { epubPath?: unknown; isVaultPath?: unknown };
	if (candidate.isVaultPath !== true || typeof candidate.epubPath !== "string") return null;
	return isSafeVaultEpubPath(candidate.epubPath) ? candidate.epubPath : null;
}
