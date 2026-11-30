import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { readBoundedRegularFile } from "./boundedFileRead";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	for (const directory of temporaryDirectories.splice(0)) {
		await rm(directory, { recursive: true, force: true });
	}
});

async function temporaryFile(content: string): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "quote-leap-"));
	temporaryDirectories.push(directory);
	const path = join(directory, "source.txt");
	await writeFile(path, content);
	return path;
}

describe("readBoundedRegularFile", () => {
	it("reads through a stable regular-file handle", async () => {
		const data = await readBoundedRegularFile(await temporaryFile("bounded text"), (size) => {
			if (size > 100) throw new Error("too large");
		});
		expect(new TextDecoder().decode(data)).toBe("bounded text");
	});

	it("rejects a file beyond the caller's size limit", async () => {
		let rejection: unknown;
		try {
			await readBoundedRegularFile(await temporaryFile("too much text"), (size) => {
				if (size > 4) throw new Error("too large");
			});
		} catch (error) {
			rejection = error;
		}
		expect((rejection as Error).message).toBe("too large");
	});
});
