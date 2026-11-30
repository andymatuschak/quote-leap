import { expect, test } from "bun:test";
import { execPath } from "node:process";
import { spawn } from "bun";
import { fileURLToPath } from "node:url";

test("EPUB reader navigation and companion lifecycle regressions", async () => {
	const fixture = new URL("../../scripts/test-fixtures/epub-reader.ts", import.meta.url);
	const process = spawn([execPath, fileURLToPath(fixture)], { stdout: "pipe", stderr: "pipe" });
	const [status, stdout, stderr] = await Promise.all([
		process.exited,
		new Response(process.stdout).text(),
		new Response(process.stderr).text(),
	]);
	expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
	expect(stdout).toContain("EPUB reader lifecycle regressions passed");
});
