import { expect, test } from "bun:test";
import { build } from "bun";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { externalPackages } from "../../scripts/buildConfig";

test("secure EPUB iframe loads from the production CommonJS bundle", async () => {
	// Native Bun TypeScript imports unwrap Babel's default export differently.
	// Evaluate the built bytes as Obsidian does, not through Bun's module loader.
	const result = await build({
		entrypoints: [fileURLToPath(new URL("./secureEpubIframeView.ts", import.meta.url))],
		format: "cjs",
		target: "node",
		minify: true,
		external: externalPackages,
	});
	expect(result.success).toBe(true);
	const module = { exports: {} as { SecureEpubIframeView?: unknown } };
	runInNewContext(await result.outputs[0]!.text(), {
		module,
		exports: module.exports,
		require: createRequire(import.meta.url),
	});
	expect(typeof module.exports.SecureEpubIframeView).toBe("function");
});
