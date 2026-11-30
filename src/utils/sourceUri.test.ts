import { describe, expect, it } from "bun:test";
import { tmpdir } from "os";
import { resolve } from "path";
import { fileURLToPath } from "url";
import { sourceUri } from "./sourceUri";

describe("sourceUri", () => {
	it("encodes reserved characters in vault paths without flattening folders", () => {
		expect(sourceUri("Books/Why #1? (final) %.epub", "vault")).toBe(
			"Books/Why%20%231%3F%20%28final%29%20%25.epub",
		);
	});

	it("creates a valid external file URL", () => {
		const path = resolve(tmpdir(), "Why #1? (final) %.epub");
		const uri = sourceUri(path, "external");
		expect(fileURLToPath(uri)).toBe(path);
		expect(uri).toContain("Why%20%231%3F%20%28final%29%20%25.epub");
		expect(() => new URL(uri)).not.toThrow();
	});
});
