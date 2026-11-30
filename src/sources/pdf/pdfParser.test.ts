import { describe, expect, it, mock } from "bun:test";
import { parsePdf, type PdfJsRuntime } from "./pdfParser";
import type { PdfTextItem } from "./pdfText";

type TextChunk = { items: (PdfTextItem | { type: string })[] };

function item(str: string): PdfTextItem {
	return { str, transform: [12, 0, 0, 12, 40, 700], width: 200, height: 12 };
}

function pageRuntime(
	stream: ReadableStream<TextChunk>,
	{
		cleanup = mock(() => {}),
		destroy = mock(() => Promise.resolve()),
	}: { cleanup?: () => void; destroy?: () => Promise<void> } = {},
) {
	const streamTextContent = mock(() => stream);
	const runtime: PdfJsRuntime = {
		getDocument: () => ({
			promise: Promise.resolve({
				numPages: 1,
				getPage: () =>
					Promise.resolve({
						getViewport: () => ({
							width: 600,
							height: 800,
							transform: [1, 0, 0, -1, 0, 800],
						}),
						streamTextContent,
						cleanup,
					}),
			}),
			destroy,
		}),
	};
	return { runtime, cleanup, destroy, streamTextContent };
}

function textStream(text = "A searchable sentence."): ReadableStream<TextChunk> {
	return new ReadableStream({
		start(controller) {
			controller.enqueue({ items: [item(text)] });
			controller.close();
		},
	});
}

function errorMessage(error: unknown): string {
	expect(error).toBeInstanceOf(Error);
	return error instanceof Error ? error.message : "";
}

describe("PDF extraction lifecycle", () => {
	it("always destroys a loading task that fails, with actionable password errors", async () => {
		const destroy = mock(() => Promise.resolve());
		const runtime: PdfJsRuntime = {
			getDocument: () => ({
				promise: Promise.reject(
					Object.assign(new Error("password"), { name: "PasswordException" }),
				),
				destroy,
			}),
		};
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("unlocked copy");
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("rejects excessive pages before extracting any", async () => {
		const getPage = mock(() => Promise.reject(new Error("must not load a page")));
		const destroy = mock(() => Promise.resolve());
		const runtime: PdfJsRuntime = {
			getDocument: () => ({
				promise: Promise.resolve({ numPages: 2001, getPage }),
				destroy,
			}),
		};
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("2,000 pages");
		expect(getPage).not.toHaveBeenCalled();
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("releases the reader and cleans up the page and task after an extraction failure", async () => {
		const stream = new ReadableStream<TextChunk>({
			pull(controller) {
				controller.error(new Error("bad text"));
			},
		});
		const { runtime, cleanup, destroy } = pageRuntime(stream);
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("bad text");
		expect(stream.locked).toBe(false);
		expect(cleanup).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("uses local safe extraction options and does not transfer the caller's buffer", async () => {
		const data = new Uint8Array([1, 2, 3]).buffer;
		let options: Parameters<PdfJsRuntime["getDocument"]>[0] | undefined;
		const runtime: PdfJsRuntime = {
			getDocument: (value) => {
				options = value;
				return {
					promise: Promise.resolve({
						numPages: 0,
						getPage: () => Promise.reject(new Error()),
					}),
					destroy: () => Promise.resolve(),
				};
			},
		};
		const error = await parsePdf(data, runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("no searchable text");
		expect(options).toMatchObject({
			isEvalSupported: false,
			disableFontFace: true,
			useSystemFonts: false,
			useWorkerFetch: false,
		});
		expect(options?.data.buffer).not.toBe(data);
		expect(options?.data).toEqual(new Uint8Array([1, 2, 3]));
	});

	it("uses unnormalized text and releases resources after a successful stream", async () => {
		const stream = textStream();
		const { runtime, streamTextContent, cleanup, destroy } = pageRuntime(stream);
		expect((await parsePdf(new ArrayBuffer(0), runtime)).text).toBe("A searchable sentence.");
		expect(streamTextContent).toHaveBeenCalledWith({ disableNormalization: true });
		expect(stream.locked).toBe(false);
		expect(cleanup).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it.each([
		["characters", [item("x".repeat(5_000_001))]],
		["items per page", Array.from({ length: 20_001 }, () => item("x"))],
	] as const)(
		"aborts excess %s at the first chunk, cancels and releases the stream",
		async (_label, items) => {
			const cancel = mock(() => {});
			const pull = mock((controller: ReadableStreamDefaultController<TextChunk>) => {
				controller.enqueue({ items: [...items] });
			});
			const stream = new ReadableStream<TextChunk>({ pull, cancel }, { highWaterMark: 0 });
			const { runtime, cleanup, destroy } = pageRuntime(stream);
			const error = await parsePdf(new ArrayBuffer(0), runtime).catch(
				(error: unknown) => error,
			);
			expect(errorMessage(error)).toMatch(/safety limit|too many text items/i);
			expect(pull).toHaveBeenCalledTimes(1);
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(stream.locked).toBe(false);
			expect(cleanup).toHaveBeenCalledTimes(1);
			expect(destroy).toHaveBeenCalledTimes(1);
		},
	);

	it("times out a stalled loading task and destroys it exactly once", async () => {
		const destroy = mock(() => Promise.resolve());
		const runtime: PdfJsRuntime = {
			getDocument: () => ({ promise: new Promise(() => {}), destroy }),
		};
		const error = await parsePdf(new ArrayBuffer(0), runtime, 5).catch(
			(error: unknown) => error,
		);
		expect(errorMessage(error)).toMatch(/timed out|timeout|too long/i);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("enforces the total item budget across individually acceptable pages", async () => {
		const cleanup = mock(() => {});
		const destroy = mock(() => Promise.resolve());
		const items = Array.from({ length: 20_000 }, () => item("x"));
		const getPage = mock(() =>
			Promise.resolve({
				getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
				streamTextContent: () =>
					new ReadableStream<TextChunk>({
						start(controller) {
							controller.enqueue({ items });
							controller.close();
						},
					}),
				cleanup,
			}),
		);
		const runtime: PdfJsRuntime = {
			getDocument: () => ({ promise: Promise.resolve({ numPages: 30, getPage }), destroy }),
		};
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("safety limit");
		expect(getPage).toHaveBeenCalledTimes(26);
		expect(cleanup).toHaveBeenCalledTimes(26);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("preserves an actionable password error when task destruction also fails", async () => {
		const destroy = mock(() => Promise.reject(new Error("destroy failed")));
		const runtime: PdfJsRuntime = {
			getDocument: () => ({
				promise: Promise.reject(
					Object.assign(new Error("password"), { name: "PasswordException" }),
				),
				destroy,
			}),
		};
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toContain("unlocked copy");
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("surfaces task cleanup failure when extraction otherwise succeeds", async () => {
		const destroy = mock(() => Promise.reject(new Error("destroy failed")));
		const { runtime, cleanup } = pageRuntime(textStream(), { destroy });
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toBe("destroy failed");
		expect(cleanup).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("still destroys the task if successful page extraction fails during page cleanup", async () => {
		const cleanup = mock(() => {
			throw new Error("page cleanup failed");
		});
		const { runtime, destroy } = pageRuntime(textStream(), { cleanup });
		const error = await parsePdf(new ArrayBuffer(0), runtime).catch((error: unknown) => error);
		expect(errorMessage(error)).toBe("page cleanup failed");
		expect(cleanup).toHaveBeenCalledTimes(1);
		expect(destroy).toHaveBeenCalledTimes(1);
	});
});
