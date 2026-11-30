import { FileSystemAdapter, TFile, type Vault } from "obsidian";
import { isSafeVaultEpubPath } from "./safeVaultPath";

/**
 * Resolve an existing vault EPUB without allowing the requested path to escape
 * the vault. Returning null also covers mobile/non-filesystem vault adapters.
 */
export function resolveVaultEpubPath(vault: Vault, vaultPath: string): string | null {
	if (!isSafeVaultEpubPath(vaultPath)) return null;

	const file = vault.getAbstractFileByPath(vaultPath);
	const adapter = vault.adapter;
	if (!(file instanceof TFile) || !(adapter instanceof FileSystemAdapter)) return null;
	if (file.extension.toLowerCase() !== "epub") return null;

	return adapter.getFullPath(file.path);
}
