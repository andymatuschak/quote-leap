import { describe, expect, it } from "bun:test";
import { persistedEpubReaderState, persistedVaultEpubPath } from "./epubReaderState";

describe("EPUB reader workspace state", () => {
	it("persists only a safe vault-relative EPUB path and marker", () => {
		expect(persistedEpubReaderState("Books/My Book.epub")).toEqual({
			epubPath: "Books/My Book.epub",
			isVaultPath: true,
		});
	});

	it("does not persist external or escaping paths", () => {
		expect(persistedEpubReaderState(null)).toEqual({});
		expect(persistedEpubReaderState("/Users/andy/Book.epub")).toEqual({});
		expect(persistedEpubReaderState("../Book.epub")).toEqual({});
	});

	it("restores only the explicit vault-state shape", () => {
		const restoredPath = persistedVaultEpubPath({
			epubPath: "Books/Book.epub",
			isVaultPath: true,
			selector: { exact: "private quotation" },
			sourcePath: "Private note.md",
		});
		expect(restoredPath).toBe("Books/Book.epub");
		expect(persistedEpubReaderState(restoredPath)).toEqual({
			epubPath: "Books/Book.epub",
			isVaultPath: true,
		});
		expect(persistedVaultEpubPath({ epubPath: "/tmp/Book.epub" })).toBeNull();
		expect(persistedVaultEpubPath({ epubPath: "../Book.epub", isVaultPath: true })).toBeNull();
	});
});
