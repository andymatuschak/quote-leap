import { startHighlightFade } from "./highlightFade";

/** Raw PDF.js text-item coordinates, not cleaned extraction offsets. */
export interface PdfHighlightRange {
	readonly pageNumber: number;
	readonly itemIndex: number;
	readonly startOffset: number;
	readonly endOffset: number;
}

export interface PdfHighlightRect {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

interface NativePdfView {
	readonly containerEl: HTMLElement;
	readonly viewer?: unknown;
}

interface NativePdfChild {
	getPage(pageNumber: number): unknown;
	on?: (event: string, callback: () => void) => unknown;
	off?: (event: string, callback: () => void) => unknown;
	pdfViewer?: unknown;
}

interface PdfPageScroller {
	scrollPageIntoView(options: { pageNumber: number }): void;
}

const OVERLAY_CLASS = "quote-leap-pdf-linked-quotes";
const TARGET_CLASS = "quote-leap-pdf-target";
const TARGET_DURATION_MS = 1800;
const SVG_NS = "http://www.w3.org/2000/svg";
const RENDER_EVENTS = [
	"textlayerrendered",
	"pagerendered",
	"annotationlayerrendered",
	"scalechanging",
	"rotationchanging",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isElement(value: unknown): value is HTMLElement {
	return (
		isRecord(value) && value.nodeType === 1 && typeof value.getBoundingClientRect === "function"
	);
}

function isPageScroller(value: unknown): value is PdfPageScroller {
	return isRecord(value) && typeof value.scrollPageIntoView === "function";
}

function isRangeValid(range: PdfHighlightRange): boolean {
	return (
		Number.isSafeInteger(range.pageNumber) &&
		range.pageNumber > 0 &&
		Number.isSafeInteger(range.itemIndex) &&
		range.itemIndex >= 0 &&
		Number.isSafeInteger(range.startOffset) &&
		Number.isSafeInteger(range.endOffset) &&
		range.startOffset >= 0 &&
		range.endOffset > range.startOffset
	);
}

function sameRange(a: PdfHighlightRange | null, b: PdfHighlightRange): boolean {
	return (
		a?.pageNumber === b.pageNumber &&
		a.itemIndex === b.itemIndex &&
		a.startOffset === b.startOffset &&
		a.endOffset === b.endOffset
	);
}

/** Do not stack the faint companion wash beneath the stronger clicked target. */
export function subtractPdfHighlightRanges(
	ranges: readonly PdfHighlightRange[],
	targets: readonly PdfHighlightRange[],
): PdfHighlightRange[] {
	const byItem = new Map<string, PdfHighlightRange[]>();
	for (const target of targets) {
		const key = `${target.pageNumber}:${target.itemIndex}`;
		const group = byItem.get(key) ?? [];
		group.push(target);
		byItem.set(key, group);
	}
	return ranges.flatMap((range) => {
		let pieces = [range];
		for (const target of byItem.get(`${range.pageNumber}:${range.itemIndex}`) ?? []) {
			pieces = pieces.flatMap((piece) => {
				if (target.endOffset <= piece.startOffset || target.startOffset >= piece.endOffset)
					return [piece];
				const remaining: PdfHighlightRange[] = [];
				if (target.startOffset > piece.startOffset)
					remaining.push({ ...piece, endOffset: target.startOffset });
				if (target.endOffset < piece.endOffset)
					remaining.push({ ...piece, startOffset: target.endOffset });
				return remaining;
			});
		}
		return pieces;
	});
}

/** Search highlights split a text item into nested spans; offsets still count UTF-16 text. */
export function pdfTextPosition(
	root: HTMLElement,
	offset: number,
): { node: Text; offset: number } | null {
	if (!Number.isSafeInteger(offset) || offset < 0) return null;
	const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
	let remaining = offset;
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const text = node as Text;
		if (remaining <= text.length) return { node: text, offset: remaining };
		remaining -= text.length;
	}
	return null;
}

export function pdfItemRange(root: HTMLElement, start: number, end: number): Range | null {
	if (end <= start) return null;
	const from = pdfTextPosition(root, start);
	const to = pdfTextPosition(root, end);
	if (!from || !to) return null;
	const range = root.ownerDocument.createRange();
	range.setStart(from.node, from.offset);
	range.setEnd(to.node, to.offset);
	return range;
}

/** Fill word spaces between highlighted fragments on the same line. */
export function mergePdfHighlightRects(rects: readonly PdfHighlightRect[]): PdfHighlightRect[] {
	const sorted = rects
		.filter(
			(rect) =>
				Object.values(rect).every(Number.isFinite) && rect.width > 0 && rect.height > 0,
		)
		.sort((a, b) => a.top - b.top || a.left - b.left);
	const lines: PdfHighlightRect[][] = [];
	for (const rect of sorted) {
		const line = lines.at(-1);
		const first = line?.[0];
		if (
			line &&
			first &&
			Math.abs(first.top - rect.top) <= 1 &&
			Math.abs(first.height - rect.height) <= 1
		) {
			line.push(rect);
		} else {
			lines.push([rect]);
		}
	}
	const merged: PdfHighlightRect[] = [];
	for (const line of lines) {
		line.sort((a, b) => a.left - b.left);
		let run: PdfHighlightRect | undefined;
		for (const rect of line) {
			// Justified text can have wide word spaces. Scale the allowance with
			// text size, and leave larger gaps (such as column gutters) open.
			const wordGap = 0.8 * Math.min(line[0]!.height, rect.height);
			if (run && rect.left <= run.left + run.width + wordGap) {
				const top = Math.min(run.top, rect.top);
				run = {
					left: run.left,
					top,
					width: Math.max(run.left + run.width, rect.left + rect.width) - run.left,
					height: Math.max(run.top + run.height, rect.top + rect.height) - top,
				};
				merged[merged.length - 1] = run;
			} else {
				run = { ...rect };
				merged.push(run);
			}
		}
	}
	return merged;
}

/** Convert screen geometry to page padding-box coordinates, including CSS scaling/borders. */
export function pdfPageRect(
	rect: PdfHighlightRect,
	page: PdfHighlightRect,
	metrics: {
		width: number;
		height: number;
		borderLeft: number;
		borderTop: number;
		clientWidth: number;
		clientHeight: number;
	},
): PdfHighlightRect | null {
	const scaleX = page.width / metrics.width;
	const scaleY = page.height / metrics.height;
	if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0)
		return null;
	const left = Math.max(0, (rect.left - page.left) / scaleX - metrics.borderLeft);
	const top = Math.max(0, (rect.top - page.top) / scaleY - metrics.borderTop);
	const right = Math.min(
		metrics.clientWidth,
		(rect.left + rect.width - page.left) / scaleX - metrics.borderLeft,
	);
	const bottom = Math.min(
		metrics.clientHeight,
		(rect.top + rect.height - page.top) / scaleY - metrics.borderTop,
	);
	if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top)
		return null;
	return { left, top, width: right - left, height: bottom - top };
}

/**
 * The only dependency on Obsidian's private PDF viewer shape. Never rewrites the
 * native text layer, changes selection, patches prototypes, or alters PDF bytes.
 * Unsupported viewer versions simply receive no persistent highlight overlay.
 */
export class NativePdfAdapter {
	private ranges: readonly PdfHighlightRange[] = [];
	private targetRanges: readonly PdfHighlightRange[] = [];
	private targetTimer: number | null = null;
	private cancelFade: (() => void) | null = null;
	private targetStrength = 1;
	private overlays = new Map<HTMLElement, SVGSVGElement>();
	private mutationObserver: MutationObserver | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private timer: number | null = null;
	private destroyed = false;
	private pendingScroll: PdfHighlightRange | null = null;
	private scrolledTo: PdfHighlightRange | null = null;
	private eventNames: string[] = [];
	private readonly schedule = (): void => {
		if (this.destroyed || this.timer !== null) return;
		this.timer = this.window.setTimeout(() => {
			this.timer = null;
			this.paint();
		}, 0);
	};

	private constructor(
		private readonly view: NativePdfView,
		private readonly child: NativePdfChild,
		private readonly window: Window & {
			MutationObserver: typeof MutationObserver;
			ResizeObserver: typeof ResizeObserver;
		},
	) {}

	static async create(view: NativePdfView): Promise<NativePdfAdapter | null> {
		const timerWindow = view.containerEl.ownerDocument.defaultView;
		if (!timerWindow || !isRecord(view.viewer) || typeof view.viewer.then !== "function")
			return null;
		let timer: number | undefined;
		let adapter: NativePdfAdapter | undefined;
		try {
			const child: unknown = await Promise.race([
				Promise.resolve(view.viewer),
				new Promise<null>((resolve) => {
					timer = timerWindow.setTimeout(() => resolve(null), 5000);
				}),
			]);
			if (!isRecord(child) || typeof child.getPage !== "function") return null;
			adapter = new NativePdfAdapter(view, child as unknown as NativePdfChild, timerWindow);
			adapter.observe();
			return adapter;
		} catch {
			adapter?.destroy();
			return null;
		} finally {
			if (timer !== undefined) timerWindow.clearTimeout(timer);
		}
	}

	setRanges(ranges: readonly PdfHighlightRange[]): void {
		this.cancelScroll();
		if (this.destroyed) return;
		this.ranges = ranges.filter(isRangeValid);
		this.schedule();
	}

	/** The clock starts at the rendered destination, not while its page is loading. */
	flashTarget(ranges: readonly PdfHighlightRange[]): void {
		this.clearTarget();
		if (this.destroyed) return;
		this.targetRanges = ranges.filter(isRangeValid);
		this.schedule();
	}

	clearTarget(): void {
		const first = this.targetRanges[0];
		if (first && sameRange(this.pendingScroll, first)) this.cancelScroll();
		if (this.targetTimer !== null) this.window.clearTimeout(this.targetTimer);
		this.cancelFade?.();
		this.cancelFade = null;
		this.targetTimer = null;
		this.targetStrength = 1;
		this.targetRanges = [];
		this.schedule();
	}

	/** A newer navigation must not finish scrolling to an older, unrendered passage. */
	cancelScroll(): void {
		this.pendingScroll = null;
	}

	/** Returns false while the destination text layer is rendering; repaint completes the scroll. */
	scrollTo(range: PdfHighlightRange): boolean {
		this.cancelScroll();
		this.scrolledTo = null;
		if (this.destroyed || !isRangeValid(range)) return false;
		this.pendingScroll = range;
		try {
			const wrapper = this.child.pdfViewer;
			const inner = isRecord(wrapper) ? wrapper.pdfViewer : undefined;
			// Current Obsidian wraps PDF.js's viewer; tolerate the older direct shape.
			const viewer = isPageScroller(inner) ? inner : isPageScroller(wrapper) ? wrapper : null;
			viewer?.scrollPageIntoView({ pageNumber: range.pageNumber });
		} catch {
			// Root navigation also supplies a public page subpath as a fallback.
		}
		return this.scrollToPending();
	}

	destroy(): void {
		this.destroyed = true;
		this.clearTarget();
		if (this.timer !== null) this.window.clearTimeout(this.timer);
		this.timer = null;
		this.mutationObserver?.disconnect();
		this.resizeObserver?.disconnect();
		for (const event of this.eventNames) {
			try {
				this.child.off?.(event, this.schedule);
			} catch {
				/* A viewer being torn down can already have lost its event bus. */
			}
		}
		for (const overlay of this.overlays.values()) overlay.remove();
		this.overlays.clear();
		this.ranges = [];
		this.pendingScroll = null;
	}

	private observe(): void {
		if (typeof this.child.on === "function" && typeof this.child.off === "function") {
			for (const event of RENDER_EVENTS) {
				try {
					this.child.on(event, this.schedule);
					this.eventNames.push(event);
				} catch {
					/* DOM observation remains available if a private event changed. */
				}
			}
		}
		if (typeof this.window.MutationObserver === "function") {
			this.mutationObserver = new this.window.MutationObserver((records) => {
				if (records.some((record) => !this.isOverlayMutation(record))) this.schedule();
			});
			this.mutationObserver.observe(this.view.containerEl, {
				subtree: true,
				childList: true,
				characterData: true,
			});
		}
		if (typeof this.window.ResizeObserver === "function") {
			this.resizeObserver = new this.window.ResizeObserver(this.schedule);
			this.resizeObserver.observe(this.view.containerEl);
		}
	}

	private isOverlayMutation(record: MutationRecord): boolean {
		const target =
			record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
		if (target?.closest(`.${OVERLAY_CLASS}`)) return true;
		const changed = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
		return (
			changed.length > 0 &&
			changed.every(
				(node) =>
					node.nodeType === 1 && (node as Element).classList.contains(OVERLAY_CLASS),
			)
		);
	}

	private pageElement(pageNumber: number): HTMLElement | null {
		try {
			const page = this.child.getPage(pageNumber);
			if (isRecord(page) && isElement(page.div) && this.view.containerEl.contains(page.div))
				return page.div;
		} catch {
			/* Unrendered/evicted pages are normal. */
		}
		return this.view.containerEl.querySelector<HTMLElement>(
			`.page[data-page-number="${pageNumber}"]`,
		);
	}

	private itemElement(page: HTMLElement, itemIndex: number): HTMLElement | null {
		return page.querySelector<HTMLElement>(`.textLayer [data-idx="${itemIndex}"]`);
	}

	private geometry(page: HTMLElement, ranges: readonly PdfHighlightRange[]): PdfHighlightRect[] {
		const pageBounds = page.getBoundingClientRect();
		const metrics = {
			width: page.offsetWidth,
			height: page.offsetHeight,
			borderLeft: page.clientLeft,
			borderTop: page.clientTop,
			clientWidth: page.clientWidth,
			clientHeight: page.clientHeight,
		};
		const rectangles: PdfHighlightRect[] = [];
		for (const span of ranges) {
			const item = this.itemElement(page, span.itemIndex);
			if (!item) continue;
			const range = pdfItemRange(item, span.startOffset, span.endOffset);
			if (!range) continue;
			for (const clientRect of Array.from(range.getClientRects())) {
				const rect = pdfPageRect(clientRect, pageBounds, metrics);
				if (rect) rectangles.push(rect);
			}
		}
		return mergePdfHighlightRects(rectangles);
	}

	private paint(): void {
		if (this.destroyed) return;
		this.scrollToPending();
		this.startTargetIfReady();
		const targets = this.targetTimer !== null || this.cancelFade ? this.targetRanges : [];
		const pages = new Map<
			number,
			{ persistent: PdfHighlightRange[]; target: PdfHighlightRange[] }
		>();
		const persistent = subtractPdfHighlightRanges(this.ranges, targets);
		for (const [kind, ranges] of [
			["persistent", persistent],
			["target", targets],
		] as const) {
			for (const range of ranges) {
				const groups = pages.get(range.pageNumber) ?? { persistent: [], target: [] };
				groups[kind].push(range);
				pages.set(range.pageNumber, groups);
			}
		}
		const active = new Set<HTMLElement>();
		for (const [pageNumber, groups] of pages) {
			const page = this.pageElement(pageNumber);
			if (!page) continue;
			try {
				const rectangles = [
					...this.geometry(page, groups.persistent).map((rect) => ({
						rect,
						target: false,
					})),
					...this.geometry(page, groups.target).map((rect) => ({ rect, target: true })),
				];
				if (!rectangles.length) continue;
				active.add(page);
				let overlay = this.overlays.get(page);
				if (!overlay || overlay.parentElement !== page) {
					overlay?.remove();
					overlay = page.ownerDocument.createElementNS(SVG_NS, "svg");
					overlay.classList.add(OVERLAY_CLASS);
					overlay.setAttribute("aria-hidden", "true");
					overlay.setAttribute("focusable", "false");
					page.append(overlay);
					this.overlays.set(page, overlay);
				}
				overlay.style.setProperty(
					"--quote-leap-target-strength",
					String(this.targetStrength),
				);
				const nodes = rectangles.map(({ rect, target }) => {
					const node = page.ownerDocument.createElementNS(SVG_NS, "rect");
					if (target) node.classList.add(TARGET_CLASS);
					node.setAttribute("x", String(rect.left));
					node.setAttribute("y", String(rect.top));
					node.setAttribute("width", String(rect.width));
					node.setAttribute("height", String(rect.height));
					return node;
				});
				overlay.replaceChildren(...nodes);
			} catch {
				/* Fail closed when native DOM/range behavior is incompatible. */
			}
		}
		for (const [page, overlay] of this.overlays) {
			if (!active.has(page)) {
				overlay.remove();
				this.overlays.delete(page);
			}
		}
	}

	private startTargetIfReady(): void {
		const first = this.targetRanges[0];
		if (!first || this.targetTimer !== null || this.cancelFade) return;
		const page = this.pageElement(first.pageNumber);
		try {
			if (!page || !this.geometry(page, [first]).length) return;
			if (!sameRange(this.scrolledTo, first)) {
				this.pendingScroll = first;
				if (!this.scrollToPending()) return;
			}
			this.targetTimer = this.window.setTimeout(() => {
				this.targetTimer = null;
				this.cancelFade = startHighlightFade(
					this.window,
					(strength) => {
						this.targetStrength = strength;
						for (const overlay of this.overlays.values()) {
							overlay.style.setProperty(
								"--quote-leap-target-strength",
								String(strength),
							);
						}
					},
					() => this.clearTarget(),
				);
			}, TARGET_DURATION_MS);
		} catch {
			/* A missing or incompatible native text layer gets no target flash. */
		}
	}

	private scrollToPending(): boolean {
		const target = this.pendingScroll;
		if (!target) return false;
		const page = this.pageElement(target.pageNumber);
		const item = page && this.itemElement(page, target.itemIndex);
		if (!item || !pdfItemRange(item, target.startOffset, target.endOffset)) return false;
		try {
			item.scrollIntoView({ block: "center", inline: "nearest" });
			this.pendingScroll = null;
			this.scrolledTo = target;
			return true;
		} catch {
			return false;
		}
	}
}
