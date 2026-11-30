import { describe, expect, it } from "bun:test";
import JSZip from "jszip";
import {
	loadValidatedEpubArchive,
	readBoundedEpubText,
	validateEpubArchive,
} from "./epubArchiveLimits";

async function loadedZip(contents: Record<string, string>): Promise<JSZip> {
	const source = new JSZip();
	for (const [path, content] of Object.entries(contents)) source.file(path, content);
	return JSZip.loadAsync(await source.generateAsync({ type: "arraybuffer" }));
}

describe("EPUB archive limits", () => {
	it("accepts an ordinary bounded archive", async () => {
		const archive = await loadedZip({ "META-INF/container.xml": "<container/>" });
		expect(() => validateEpubArchive(archive)).not.toThrow();
		const bytes = await archive.generateAsync({ type: "arraybuffer" });
		expect(
			(await loadValidatedEpubArchive(bytes)).file("META-INF/container.xml"),
		).not.toBeNull();
	});

	it("checks decompressed text against the requested limit", async () => {
		const archive = await loadedZip({ "chapter.xhtml": "longer than ten" });
		const chapter = archive.file("chapter.xhtml");
		expect(chapter).not.toBeNull();
		if (chapter) {
			let rejection: unknown;
			try {
				await readBoundedEpubText(chapter, "content document", 10);
			} catch (error) {
				rejection = error;
			}
			expect(rejection).toBeInstanceOf(Error);
			expect((rejection as Error).message).toContain("text-entry safety limit");
		}
	});
});
