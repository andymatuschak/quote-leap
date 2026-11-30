import { build } from "bun";
import { watch } from "fs";
import { exit } from "process";
import { buildBanner, externalPackages } from "./buildConfig";

async function doBuild() {
	const result = await build({
		entrypoints: ["src/main.ts"],
		outdir: ".",
		naming: "[name].js",
		format: "cjs",
		target: "node",
		banner: await buildBanner(),
		external: externalPackages,
		sourcemap: "inline",
		minify: false,
	});

	if (!result.success) {
		console.error("Build failed:", result.logs);
		return;
	}

	// Bun writes files automatically when using outdir
	if (result.outputs && result.outputs.length > 0) {
		console.debug("Rebuilt main.js");
	}
}

// Initial build
await doBuild();
console.debug("Watching for changes...");

// Watch mode using fs.watch
const watcher = watch("src", { recursive: true }, (_eventType, filename) => {
	if (filename && (filename.endsWith(".ts") || filename.endsWith(".tsx"))) {
		void doBuild();
	}
});

// Keep the process alive
process.on("SIGINT", () => {
	watcher.close();
	exit(0);
});
