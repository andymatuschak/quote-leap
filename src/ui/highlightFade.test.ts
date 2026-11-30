import { describe, expect, it } from "bun:test";
import { HIGHLIGHT_FADE_MS, startHighlightFade } from "./highlightFade";

type AnimationWindow = Parameters<typeof startHighlightFade>[0];

/** A per-test clock: frame delivery is independent of the timeout deadline. */
function localClock() {
	let now = 0;
	let nextId = 0;
	const frames = new Map<number, FrameRequestCallback>();
	const timers = new Map<number, { deadline: number; callback: () => void }>();
	const window: AnimationWindow = {
		performance: { now: () => now } as Performance,
		requestAnimationFrame: (callback) => {
			const id = ++nextId;
			frames.set(id, callback);
			return id;
		},
		cancelAnimationFrame: (id) => {
			frames.delete(id);
		},
		setTimeout: (callback: TimerHandler, delay = 0) => {
			if (typeof callback !== "function") throw new Error("Expected a timer callback");
			const id = ++nextId;
			timers.set(id, { deadline: now + delay, callback: callback as () => void });
			return id;
		},
		clearTimeout: (id) => {
			if (id !== undefined) timers.delete(id);
		},
	};
	return {
		window,
		frames,
		timers,
		frameAt(time: number) {
			now = time;
			// New callbacks belong to the next frame, not the current batch.
			const pending = [...frames];
			for (const [id, callback] of pending) {
				if (!frames.delete(id)) continue;
				callback(now);
			}
		},
		advanceTo(time: number) {
			for (;;) {
				const next = [...timers]
					.filter(([, timer]) => timer.deadline <= time)
					.sort((a, b) => a[1].deadline - b[1].deadline)[0];
				if (!next) break;
				const [id, timer] = next;
				now = timer.deadline;
				timers.delete(id);
				timer.callback();
			}
			now = time;
		},
	};
}

describe("shared highlight fade", () => {
	it("fades from full strength through intermediate values to zero in 100 ms", () => {
		const clock = localClock();
		const progress: number[] = [];
		let completed = 0;
		startHighlightFade(
			clock.window,
			(strength) => progress.push(strength),
			() => {
				completed++;
			},
		);
		expect(HIGHLIGHT_FADE_MS).toBe(100);
		expect(progress).toEqual([1]);
		expect(completed).toBe(0);
		clock.frameAt(25);
		clock.frameAt(50);
		clock.frameAt(99);
		expect(progress).toHaveLength(4);
		expect(progress[1]).toBeCloseTo(0.75);
		expect(progress[2]).toBeCloseTo(0.5);
		expect(progress[3]).toBeCloseTo(0.01);
		expect(completed).toBe(0);
		clock.frameAt(100);
		expect(progress.at(-1)).toBe(0);
		expect(completed).toBe(1);
		expect(clock.frames.size).toBe(0);
		expect(clock.timers.size).toBe(0);
		clock.advanceTo(1000);
		clock.frameAt(1000);
		expect(completed).toBe(1);
		expect(progress).toHaveLength(5);
	});

	it("uses the deadline to clean up a hidden reader receiving no animation frames", () => {
		const clock = localClock();
		const progress: number[] = [];
		let completed = 0;
		startHighlightFade(
			clock.window,
			(strength) => progress.push(strength),
			() => {
				completed++;
			},
		);
		const staleFrame = [...clock.frames.values()][0]!;
		clock.advanceTo(99);
		expect(progress).toEqual([1]);
		expect(completed).toBe(0);
		clock.advanceTo(100);
		expect(progress).toEqual([1, 0]);
		expect(completed).toBe(1);
		expect(clock.frames.size).toBe(0);
		expect(clock.timers.size).toBe(0);
		// Even an already-dequeued frame cannot complete the fade a second time.
		staleFrame(100);
		expect(progress).toEqual([1, 0]);
		expect(completed).toBe(1);
	});

	it("cancels queued frames, the fallback timeout, and any later callbacks", () => {
		const clock = localClock();
		const progress: number[] = [];
		let completed = 0;
		const cancel = startHighlightFade(
			clock.window,
			(strength) => progress.push(strength),
			() => {
				completed++;
			},
		);
		clock.frameAt(40);
		const staleFrame = [...clock.frames.values()][0]!;
		const staleTimeout = [...clock.timers.values()][0]!.callback;
		cancel();
		cancel();
		expect(clock.frames.size).toBe(0);
		expect(clock.timers.size).toBe(0);
		clock.advanceTo(1000);
		staleFrame(1000);
		staleTimeout();
		expect(progress).toEqual([1, 0.6]);
		expect(completed).toBe(0);
	});

	it("does not let an old cancel handle affect a newer independent fade", () => {
		const clock = localClock();
		const oldProgress: number[] = [];
		const newProgress: number[] = [];
		let oldCompleted = 0;
		let newCompleted = 0;
		const cancelOld = startHighlightFade(
			clock.window,
			(strength) => oldProgress.push(strength),
			() => {
				oldCompleted++;
			},
		);
		clock.frameAt(20);
		cancelOld();
		startHighlightFade(
			clock.window,
			(strength) => newProgress.push(strength),
			() => {
				newCompleted++;
			},
		);
		cancelOld();
		clock.frameAt(70);
		expect(newProgress).toEqual([1, 0.5]);
		expect(clock.frames.size).toBe(1);
		expect(clock.timers.size).toBe(1);
		clock.advanceTo(120);
		expect(newProgress).toEqual([1, 0.5, 0]);
		expect(newCompleted).toBe(1);
		expect(oldProgress).toEqual([1, 0.8]);
		expect(oldCompleted).toBe(0);
	});

	it("does not queue another frame if the progress callback cancels the fade", () => {
		const clock = localClock();
		const progress: number[] = [];
		let completed = 0;
		let cancel = () => {};
		cancel = startHighlightFade(
			clock.window,
			(strength) => {
				progress.push(strength);
				if (strength < 1) cancel();
			},
			() => {
				completed++;
			},
		);
		clock.frameAt(50);
		expect(progress).toEqual([1, 0.5]);
		expect(clock.frames.size).toBe(0);
		expect(clock.timers.size).toBe(0);
		clock.advanceTo(1000);
		expect(completed).toBe(0);
	});
});
