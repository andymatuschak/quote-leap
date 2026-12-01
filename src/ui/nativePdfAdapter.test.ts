import { sleep } from "bun";
import { describe, expect, it } from "bun:test";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import {
	mergePdfHighlightRects,
	NativePdfAdapter,
	pdfItemRange,
	pdfPageRect,
	pdfTextPosition,
	subtractPdfHighlightRanges,
} from "./nativePdfAdapter";

function documentWith(html: string): Document {
	return new LinkedomDOMParser().parseFromString(
		`<html><body>${html}</body></html>`,
		"text/html",
	) as unknown as Document;
}

describe("native PDF range geometry", () => {
	it("retains raw UTF-16 offsets through native search/selection span wrappers", () => {
		const document = documentWith(
			'<span id="item">A<span class="mod-focused">🌍<b>bc</b></span>def</span>',
		);
		const item = document.getElementById("item")!;
		const position = pdfTextPosition(item, 4)!;
		expect(position.node.textContent).toBe("bc");
		expect(position.offset).toBe(1);
		expect(pdfTextPosition(item, 8)?.offset).toBe(3);
		expect(pdfTextPosition(item, 9)).toBeNull();
		expect(pdfTextPosition(item, -1)).toBeNull();
		expect(pdfTextPosition(item, 0.5)).toBeNull();
	});

	it("constructs a range across nested native text spans without changing them", () => {
		const document = documentWith('<span id="item">ab<span>cd</span>ef</span>');
		const item = document.getElementById("item")!;
		const original = item.innerHTML;
		let start: [Node, number] | undefined;
		let end: [Node, number] | undefined;
		document.createRange = () =>
			({
				setStart: (node: Node, offset: number) => {
					start = [node, offset];
				},
				setEnd: (node: Node, offset: number) => {
					end = [node, offset];
				},
			}) as unknown as Range;
		expect(pdfItemRange(item, 1, 5)).not.toBeNull();
		expect(start?.[0].textContent).toBe("ab");
		expect(start?.[1]).toBe(1);
		expect(end?.[0].textContent).toBe("ef");
		expect(end?.[1]).toBe(1);
		expect(item.innerHTML).toBe(original);
		expect(pdfItemRange(item, 2, 2)).toBeNull();
		expect(pdfItemRange(item, 1, 10)).toBeNull();
	});

	it("merges duplicate or adjacent same-line fragments, but not columns or lines", () => {
		expect(
			mergePdfHighlightRects([
				{ left: 12, top: 10, width: 7, height: 12 },
				{ left: 10, top: 10, width: 5, height: 12 },
				{ left: 20, top: 10, width: 10, height: 12 },
				{ left: 100, top: 10, width: 10, height: 12 },
				{ left: 10, top: 24, width: 30, height: 12 },
				{ left: 10, top: 24, width: 0, height: 12 },
				{ left: Number.NaN, top: 24, width: 10, height: 12 },
			]),
		).toEqual([
			{ left: 10, top: 10, width: 20, height: 12 },
			{ left: 100, top: 10, width: 10, height: 12 },
			{ left: 10, top: 24, width: 30, height: 12 },
		]);
	});

	it("fills justified word spaces without crossing a gutter or merging another line", () => {
		for (const scale of [1, 2]) {
			const rect = (left: number, top: number, width: number) => ({
				left: left * scale,
				top: top * scale,
				width: width * scale,
				height: 12 * scale,
			});
			expect(
				mergePdfHighlightRects([
					rect(38, 10, 10),
					rect(100, 10, 20),
					rect(10, 10, 20),
					rect(10, 24, 15),
				]),
			).toEqual([rect(10, 10, 38), rect(100, 10, 20), rect(10, 24, 15)]);
		}
	});

	it("keeps columns separate when the right column starts slightly higher", () => {
		const right = { left: 430, top: 120, width: 73, height: 12 };
		const left = { left: 45, top: 120.5, width: 90, height: 12 };
		expect(mergePdfHighlightRects([left, right])).toEqual([left, right]);
	});

	it("projects, clips and rejects empty rectangles using current page size and scale", () => {
		const page = { left: 100, top: 200, width: 404, height: 604 };
		const metrics = {
			width: 202,
			height: 302,
			borderLeft: 1,
			borderTop: 1,
			clientWidth: 200,
			clientHeight: 300,
		};
		expect(pdfPageRect({ left: 122, top: 242, width: 40, height: 20 }, page, metrics)).toEqual({
			left: 10,
			top: 20,
			width: 20,
			height: 10,
		});
		expect(pdfPageRect({ left: 90, top: 190, width: 40, height: 40 }, page, metrics)).toEqual({
			left: 0,
			top: 0,
			width: 14,
			height: 14,
		});
		expect(pdfPageRect({ left: 0, top: 0, width: 10, height: 10 }, page, metrics)).toBeNull();
		expect(pdfPageRect(page, page, { ...metrics, width: 0 })).toBeNull();
	});

	it("subtracts only target glyph intervals, including partial and overlapping targets", () => {
		const range = { pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 20 };
		const otherPage = { ...range, pageNumber: 2 };
		const otherItem = { ...range, itemIndex: 1 };
		expect(
			subtractPdfHighlightRanges(
				[range, otherPage, otherItem],
				[
					{ ...range, startOffset: 3, endOffset: 7 },
					{ ...range, startOffset: 5, endOffset: 10 },
					{ ...range, startOffset: 13, endOffset: 20 },
				],
			),
		).toEqual([
			{ ...range, endOffset: 3 },
			{ ...range, startOffset: 10, endOffset: 13 },
			otherPage,
			otherItem,
		]);
		expect(range).toEqual({ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 20 });
		expect(subtractPdfHighlightRanges([range], [range])).toEqual([]);
	});
});

function configurePageGeometry(page: HTMLElement): void {
	Object.defineProperties(page, {
		offsetWidth: { value: 202 },
		offsetHeight: { value: 302 },
		clientLeft: { value: 1 },
		clientTop: { value: 1 },
		clientWidth: { value: 200 },
		clientHeight: { value: 300 },
	});
	page.getBoundingClientRect = () =>
		({ left: 100, top: 200, width: 202, height: 302 }) as DOMRect;
}

function viewerFixture() {
	const document = documentWith(
		'<div id="reader"><div class="page" data-page-number="1"><div class="textLayer"><span data-idx="0">First passage</span></div></div></div>',
	);
	const containerEl = document.getElementById("reader")!;
	const page = containerEl.querySelector<HTMLElement>(".page")!;
	const item = page.querySelector<HTMLElement>("span")!;
	configurePageGeometry(page);
	let clientRect = { left: 110, top: 220, width: 40, height: 12 };
	document.createRange = () =>
		({
			setStart() {},
			setEnd() {},
			getClientRects: () => [clientRect],
		}) as unknown as Range;
	let scrolls = 0;
	item.scrollIntoView = () => {
		scrolls++;
	};
	const events = new Map<string, () => void>();
	const child = {
		getPage: () => ({ div: page }),
		on: (event: string, callback: () => void) => {
			events.set(event, callback);
		},
		off: (event: string) => {
			events.delete(event);
		},
	};
	return {
		containerEl,
		page,
		item,
		child,
		events,
		scrolls: () => scrolls,
		setRect: (rect: typeof clientRect) => {
			clientRect = rect;
		},
	};
}

const settle = () => sleep(10);

describe("native PDF adapter lifecycle", () => {
	it("declines unsupported or rejected viewer internals", async () => {
		const { containerEl } = viewerFixture();
		expect(await NativePdfAdapter.create({ containerEl })).toBeNull();
		expect(
			await NativePdfAdapter.create({ containerEl, viewer: Promise.resolve({}) }),
		).toBeNull();
		expect(
			await NativePdfAdapter.create({
				containerEl,
				viewer: Promise.reject(new Error("closed")),
			}),
		).toBeNull();
	});

	it("paints independent overlays, repaints on native events, and cleans up listeners", async () => {
		const fixture = viewerFixture();
		const adapter = await NativePdfAdapter.create({
			containerEl: fixture.containerEl,
			viewer: Promise.resolve(fixture.child),
		});
		expect(adapter).not.toBeNull();
		const original = fixture.item.innerHTML;
		adapter!.setRanges([{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }]);
		await settle();
		expect(fixture.page.querySelector("svg rect")?.getAttribute("x")).toBe("9");
		expect(fixture.item.innerHTML).toBe(original);
		fixture.setRect({ left: 120, top: 230, width: 30, height: 14 });
		fixture.events.get("textlayerrendered")?.();
		await settle();
		expect(fixture.page.querySelector("svg rect")?.getAttribute("x")).toBe("19");
		expect(
			adapter!.scrollTo({ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }),
		).toBe(true);
		expect(fixture.scrolls()).toBe(1);
		adapter!.destroy();
		expect(fixture.page.querySelector("svg")).toBeNull();
		expect(fixture.events.size).toBe(0);
		await settle();
		expect(fixture.page.querySelector("svg")).toBeNull();
	});

	it("rebuilds after native search span mutations and removes stale or invalid ranges", async () => {
		const fixture = viewerFixture();
		const adapter = (await NativePdfAdapter.create({
			containerEl: fixture.containerEl,
			viewer: Promise.resolve(fixture.child),
		}))!;
		adapter.setRanges([{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }]);
		await settle();
		fixture.item.replaceChildren(
			fixture.item.ownerDocument.createTextNode("First "),
			documentWith("<span>passage</span>").body.firstElementChild!,
		);
		fixture.setRect({ left: 130, top: 220, width: 30, height: 12 });
		await settle();
		expect(fixture.page.querySelector("svg rect")?.getAttribute("x")).toBe("29");
		adapter.setRanges([{ pageNumber: 1, itemIndex: 0, startOffset: 5, endOffset: 5 }]);
		await settle();
		expect(fixture.page.querySelector("svg")).toBeNull();
		adapter.destroy();
	});

	it("waits for evicted text items before scrolling to the passage", async () => {
		const fixture = viewerFixture();
		const adapter = (await NativePdfAdapter.create({
			containerEl: fixture.containerEl,
			viewer: Promise.resolve(fixture.child),
		}))!;
		const textLayer = fixture.item.parentElement!;
		fixture.item.remove();
		expect(
			adapter.scrollTo({ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }),
		).toBe(false);
		expect(fixture.scrolls()).toBe(0);
		textLayer.append(fixture.item);
		fixture.events.get("textlayerrendered")?.();
		await settle();
		expect(fixture.scrolls()).toBe(1);
		adapter.destroy();
	});

	it.each(["cancel", "replace"] as const)(
		"does not complete a stale pending scroll after %s",
		async (action) => {
			const fixture = viewerFixture();
			const adapter = (await NativePdfAdapter.create({
				containerEl: fixture.containerEl,
				viewer: Promise.resolve(fixture.child),
			}))!;
			const textLayer = fixture.item.parentElement!;
			fixture.item.remove();
			expect(
				adapter.scrollTo({ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }),
			).toBe(false);
			if (action === "cancel") adapter.cancelScroll();
			else adapter.setRanges([]);
			textLayer.append(fixture.item);
			fixture.events.get("textlayerrendered")?.();
			await settle();
			expect(fixture.scrolls()).toBe(0);
			adapter.destroy();
		},
	);

	it.each(["direct", "wrapped"] as const)(
		"requests the destination page from a %s native PDF.js viewer",
		async (shape) => {
			const fixture = viewerFixture();
			let requestedPage = 0;
			const rawViewer = {
				scrollPageIntoView(options: { pageNumber: number }) {
					expect(this).toBe(rawViewer);
					requestedPage = options.pageNumber;
				},
			};
			const child = {
				...fixture.child,
				pdfViewer: shape === "wrapped" ? { pdfViewer: rawViewer } : rawViewer,
			};
			const adapter = (await NativePdfAdapter.create({
				containerEl: fixture.containerEl,
				viewer: Promise.resolve(child),
			}))!;
			fixture.item.remove();
			expect(
				adapter.scrollTo({ pageNumber: 7, itemIndex: 0, startOffset: 0, endOffset: 5 }),
			).toBe(false);
			expect(requestedPage).toBe(7);
			adapter.destroy();
		},
	);

	it("recreates an overlay removed by native page rerendering", async () => {
		const fixture = viewerFixture();
		const adapter = (await NativePdfAdapter.create({
			containerEl: fixture.containerEl,
			viewer: Promise.resolve(fixture.child),
		}))!;
		adapter.setRanges([{ pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 5 }]);
		await settle();
		const previous = fixture.page.querySelector("svg")!;
		previous.remove();
		fixture.events.get("pagerendered")?.();
		await settle();
		expect(fixture.page.querySelector("svg")).not.toBeNull();
		expect(fixture.page.querySelector("svg")).not.toBe(previous);
		fixture.page.remove();
		await settle();
		expect(fixture.page.querySelector("svg")).toBeNull();
		adapter.destroy();
	});
});

/** A per-document clock: never changes Bun's timers or another test's window. */
function installLocalClock(document: Document) {
	let now = 0;
	let nextId = 0;
	const timers = new Map<number, { time: number; callback: () => void }>();
	Object.defineProperty(document, "defaultView", {
		value: {
			performance: { now: () => now },
			requestAnimationFrame(callback: (time: number) => void) {
				const id = ++nextId;
				timers.set(id, { time: now + 16, callback: () => callback(now) });
				return id;
			},
			cancelAnimationFrame(id: number) {
				timers.delete(id);
			},
			setTimeout(callback: () => void, delay = 0) {
				const id = ++nextId;
				timers.set(id, { time: now + delay, callback });
				return id;
			},
			clearTimeout(id: number) {
				timers.delete(id);
			},
		},
	});
	return {
		advance(duration: number) {
			const end = now + duration;
			for (;;) {
				const next = [...timers]
					.filter(([, timer]) => timer.time <= end)
					.sort((a, b) => a[1].time - b[1].time)[0];
				if (!next) break;
				const [id, timer] = next;
				now = timer.time;
				timers.delete(id);
				timer.callback();
			}
			now = end;
		},
		pending: () => timers.size,
	};
}

async function flashFixture(pageCount = 1) {
	const fixture = viewerFixture();
	for (let number = 2; number <= pageCount; number++) {
		const page = fixture.page.cloneNode(true) as HTMLElement;
		page.setAttribute("data-page-number", String(number));
		configurePageGeometry(page);
		fixture.containerEl.append(page);
	}
	const clock = installLocalClock(fixture.containerEl.ownerDocument);
	const child = {
		...fixture.child,
		getPage: (number: number) => ({
			div: fixture.containerEl.querySelector(`.page[data-page-number="${number}"]`),
		}),
	};
	const adapter = (await NativePdfAdapter.create({
		containerEl: fixture.containerEl,
		viewer: Promise.resolve(child),
	}))!;
	return { ...fixture, clock, adapter };
}

const firstPassage = { pageNumber: 1, itemIndex: 0, startOffset: 0, endOffset: 13 };

describe("native PDF transient click target", () => {
	it("holds for 1,800 ms then fades for 100 ms without stacking or changing PDF text", async () => {
		const { adapter, page, item, clock } = await flashFixture();
		const original = item.innerHTML;
		adapter.setRanges([firstPassage]);
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage]);
		clock.advance(0);
		expect(page.querySelectorAll("svg rect").length).toBe(1);
		expect(page.querySelector("svg rect")?.classList.contains("quote-leap-pdf-target")).toBe(
			true,
		);
		expect(item.innerHTML).toBe(original);
		clock.advance(1799);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(1);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		expect(
			page.querySelector("svg")?.style.getPropertyValue("--quote-leap-target-strength"),
		).toBe("1");
		clock.advance(48);
		expect(
			Number(
				page.querySelector("svg")?.style.getPropertyValue("--quote-leap-target-strength"),
			),
		).toBeCloseTo(0.52);
		expect(page.querySelectorAll("svg rect").length).toBe(1);
		clock.advance(51);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(1);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		expect(page.querySelectorAll("svg rect").length).toBe(1);
		adapter.destroy();
		expect(clock.pending()).toBe(0);
	});

	it("starts after deferred text renders and scrolls, not at the initial click", async () => {
		const { adapter, page, item, events, clock, scrolls } = await flashFixture();
		const textLayer = item.parentElement!;
		item.remove();
		adapter.setRanges([firstPassage]);
		expect(adapter.scrollTo(firstPassage)).toBe(false);
		adapter.flashTarget([firstPassage]);
		clock.advance(10_000);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		expect(scrolls()).toBe(0);
		// A companion refresh may cancel deferred scroll, but not the clicked target.
		adapter.setRanges([firstPassage]);
		textLayer.append(item);
		events.get("textlayerrendered")?.();
		clock.advance(0);
		expect(scrolls()).toBe(1);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(1799);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(101);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		adapter.destroy();
	});

	it("keeps one expiry across pages, companion refreshes, and recycled SVGs", async () => {
		const { adapter, page, containerEl, events, clock } = await flashFixture(2);
		const secondPassage = { ...firstPassage, pageNumber: 2 };
		adapter.setRanges([firstPassage, secondPassage]);
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage, secondPassage]);
		clock.advance(0);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(2);
		clock.advance(1000);
		adapter.setRanges([firstPassage, secondPassage]);
		adapter.cancelScroll();
		page.querySelector("svg")!.remove();
		events.get("pagerendered")?.();
		clock.advance(0);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(2);
		clock.advance(900);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(0);
		expect(containerEl.querySelectorAll("svg rect").length).toBe(2);
		adapter.destroy();
	});

	it("restarts only for a new click, never allowing the old expiry to clear it", async () => {
		const { adapter, page, clock } = await flashFixture();
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage]);
		clock.advance(1000);
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage]);
		clock.advance(1000);
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(900);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		expect(page.querySelector("svg")).toBeNull();
		adapter.destroy();
	});

	it("gives a later-rendered continuation page only the remaining flash duration", async () => {
		const { adapter, containerEl, events, clock } = await flashFixture(2);
		const secondPage = containerEl.querySelector<HTMLElement>('[data-page-number="2"]')!;
		const secondItem = secondPage.querySelector<HTMLElement>(".textLayer span")!;
		const textLayer = secondItem.parentElement!;
		secondItem.remove();
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage, { ...firstPassage, pageNumber: 2 }]);
		clock.advance(1000);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		textLayer.append(secondItem);
		events.get("textlayerrendered")?.();
		clock.advance(799);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(2);
		clock.advance(101);
		expect(containerEl.querySelectorAll(".quote-leap-pdf-target").length).toBe(0);
		adapter.destroy();
	});

	it.each(["pending", "active", "fading"] as const)(
		"clears a %s target without allowing it to revive",
		async (state) => {
			const { adapter, page, item, events, clock, scrolls } = await flashFixture();
			const textLayer = item.parentElement!;
			if (state === "pending") item.remove();
			adapter.scrollTo(firstPassage);
			adapter.flashTarget([firstPassage]);
			clock.advance(state === "fading" ? 1848 : 0);
			adapter.clearTarget();
			const scrollCount = scrolls();
			if (state === "pending") textLayer.append(item);
			events.get("textlayerrendered")?.();
			clock.advance(10_000);
			expect(scrolls()).toBe(scrollCount);
			expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
			expect(clock.pending()).toBe(0);
			adapter.destroy();
		},
	);

	it.each([0, 1848])(
		"destroys target timers and overlays at %i ms without later DOM work",
		async (time) => {
			const { adapter, page, clock } = await flashFixture();
			adapter.flashTarget([firstPassage]);
			clock.advance(time);
			expect(clock.pending()).toBeGreaterThan(0);
			adapter.destroy();
			expect(clock.pending()).toBe(0);
			clock.advance(10_000);
			expect(page.querySelector("svg")).toBeNull();
		},
	);

	it("keeps current fade progress when native rendering replaces its SVG", async () => {
		const { adapter, page, events, clock } = await flashFixture();
		adapter.setRanges([firstPassage]);
		adapter.flashTarget([firstPassage]);
		clock.advance(1848);
		const before = page.querySelector("svg")!;
		const strength = before.style.getPropertyValue("--quote-leap-target-strength");
		expect(Number(strength)).toBeCloseTo(0.52);
		before.remove();
		adapter.setRanges([firstPassage]);
		events.get("pagerendered")?.();
		clock.advance(0);
		const after = page.querySelector("svg")!;
		expect(after).not.toBe(before);
		expect(after.style.getPropertyValue("--quote-leap-target-strength")).toBe(strength);
		clock.advance(52);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		expect(page.querySelectorAll("svg rect").length).toBe(1);
		adapter.destroy();
	});

	it("cancels the previous fade when a new click restores full emphasis", async () => {
		const { adapter, page, clock } = await flashFixture();
		adapter.flashTarget([firstPassage]);
		clock.advance(1848);
		expect(
			Number(
				page.querySelector("svg")?.style.getPropertyValue("--quote-leap-target-strength"),
			),
		).toBeCloseTo(0.52);
		adapter.scrollTo(firstPassage);
		adapter.flashTarget([firstPassage]);
		clock.advance(100);
		expect(
			page.querySelector("svg")?.style.getPropertyValue("--quote-leap-target-strength"),
		).toBe("1");
		expect(page.querySelectorAll(".quote-leap-pdf-target").length).toBe(1);
		clock.advance(1800);
		expect(page.querySelector(".quote-leap-pdf-target")).toBeNull();
		adapter.destroy();
		expect(clock.pending()).toBe(0);
	});
});
