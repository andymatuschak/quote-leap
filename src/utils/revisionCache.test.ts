import { expect, test } from "bun:test";
import { RevisionCache } from "./revisionCache";

test("shares a pending parse and reuses the same file revision", async () => {
	const cache = new RevisionCache<number>();
	let loads = 0;
	const load = async () => ++loads;
	const first = cache.get("book:1", load);
	expect(cache.get("book:1", load)).toBe(first);
	expect(await first).toBe(1);
	expect(await cache.get("book:2", load)).toBe(2);
});

test("evicts least recently used documents", async () => {
	const cache = new RevisionCache<number>(2);
	let loads = 0;
	const load = async () => ++loads;
	await cache.get("a", load);
	await cache.get("b", load);
	await cache.get("a", load);
	await cache.get("c", load);
	expect(await cache.get("b", load)).toBe(4);
});

test("failed and invalidated parses cannot poison a new revision", async () => {
	const cache = new RevisionCache<number>();
	let reject!: (error: Error) => void;
	const failed = cache.get(
		"book",
		() =>
			new Promise((_resolve, rejectLoad) => {
				reject = rejectLoad;
			}),
	);
	await Promise.resolve();
	cache.clear();
	const fresh = cache.get("book", async () => 42);
	reject(new Error("old failure"));
	expect(await failed.catch((error: unknown) => error)).toEqual(new Error("old failure"));
	expect(await fresh).toBe(42);
	expect(cache.get("book", async () => 100)).toBe(fresh);
});

test("deduplicates three pending documents independently of a two-entry LRU", async () => {
	const cache = new RevisionCache<number>(2);
	const completions: (() => void)[] = [];
	let loads = 0;
	const load = () =>
		new Promise<number>((resolve) => {
			const value = ++loads;
			completions.push(() => resolve(value));
		});
	const keys = ["a", "b", "c"];
	const requests = keys.map((key) => cache.get(key, load));
	for (let refresh = 0; refresh < 5; refresh++) {
		for (const [index, key] of keys.entries())
			expect(cache.get(key, load)).toBe(requests[index]!);
	}
	await Promise.resolve();
	expect(loads).toBe(3);
	completions[0]!();
	await requests[0];
	// Completing another document must not evict either unfinished parse.
	await cache.get("d", async () => 4);
	await cache.get("e", async () => 5);
	expect(cache.get("b", load)).toBe(requests[1]!);
	expect(cache.get("c", load)).toBe(requests[2]!);
	completions[1]!();
	completions[2]!();
	expect(await Promise.all(requests)).toEqual([1, 2, 3]);
	expect(loads).toBe(3);
});

test("an invalidated successful load cannot replace or remove a fresh pending load", async () => {
	const cache = new RevisionCache<number>();
	let finishOld!: (value: number) => void;
	let finishFresh!: (value: number) => void;
	const old = cache.get(
		"book",
		() =>
			new Promise<number>((resolve) => {
				finishOld = resolve;
			}),
	);
	await Promise.resolve();
	cache.clear();
	const fresh = cache.get(
		"book",
		() =>
			new Promise<number>((resolve) => {
				finishFresh = resolve;
			}),
	);
	await Promise.resolve();
	finishOld(1);
	expect(await old).toBe(1);
	expect(cache.get("book", async () => 100)).toBe(fresh);
	finishFresh(2);
	expect(await fresh).toBe(2);
	expect(cache.get("book", async () => 100)).toBe(fresh);
});

test("an invalidated successful load cannot overwrite a fresh completed entry", async () => {
	const cache = new RevisionCache<number>();
	let finishOld!: (value: number) => void;
	const old = cache.get(
		"book",
		() =>
			new Promise<number>((resolve) => {
				finishOld = resolve;
			}),
	);
	await Promise.resolve();
	cache.clear();
	const fresh = cache.get("book", async () => 42);
	expect(await fresh).toBe(42);
	finishOld(1);
	expect(await old).toBe(1);
	expect(cache.get("book", async () => 100)).toBe(fresh);
});

test("failed current loads may be retried", async () => {
	const cache = new RevisionCache<number>();
	const failure = cache.get("book", () => {
		throw new Error("unreadable");
	});
	expect(await failure.catch((error: unknown) => error)).toEqual(new Error("unreadable"));
	expect(await cache.get("book", async () => 42)).toBe(42);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
	"rejects invalid cache capacity %s",
	(capacity) => {
		expect(() => new RevisionCache(capacity)).toThrow(RangeError);
	},
);
