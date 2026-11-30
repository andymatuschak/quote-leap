import { expect, test } from "bun:test";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";
import { spawn } from "bun";

test("native PDF manager lifecycle regressions in an isolated Obsidian runtime", async () => {
	const fixture = new URL("../../scripts/test-fixtures/pdf-reader-manager.ts", import.meta.url);
	const process = spawn([execPath, fileURLToPath(fixture)], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [status, stdout, stderr] = await Promise.all([
		process.exited,
		new Response(process.stdout).text(),
		new Response(process.stderr).text(),
	]);
	expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
	expect(stdout).toContain("PDF reader manager lifecycle regressions passed");
});
