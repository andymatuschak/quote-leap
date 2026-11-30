import { expect, test } from "bun:test";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";
import { spawn } from "bun";

test("source editor activates only intentional citation link clicks", async () => {
	const fixture = new URL("../../scripts/test-fixtures/source-link-handler.ts", import.meta.url);
	const process = spawn([execPath, fileURLToPath(fixture)], { stdout: "pipe", stderr: "pipe" });
	const [status, stdout, stderr] = await Promise.all([
		process.exited,
		new Response(process.stdout).text(),
		new Response(process.stderr).text(),
	]);
	expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
	expect(stdout).toContain("Source link activation regressions passed");
});
