import { build } from "bun";
import { exit } from "process";
import { buildBanner, externalPackages } from "./buildConfig";

const result = await build({
	entrypoints: ["src/main.ts"],
	outdir: ".",
	naming: "[name].js",
	format: "cjs",
	target: "node",
	banner: await buildBanner(),
	external: externalPackages,
	sourcemap: "none",
	minify: true,
});

if (!result.success) {
	console.error("Build failed:", result.logs);
	exit(1);
}

// Bun writes files automatically when using outdir, but we verify output was generated
if (!result.outputs || result.outputs.length === 0) {
	console.error("No output generated!");
	exit(1);
}

console.debug("Build complete! Output written to main.js");
