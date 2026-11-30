import { expect, test } from "bun:test";
import { spawn } from "bun";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";

test("quote commands and editor action in an isolated Obsidian runtime", async () => {
	const fixture = new URL("../../scripts/test-fixtures/quote-commands.ts", import.meta.url);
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
	expect(stdout).toContain("Quote command regressions passed");
});
