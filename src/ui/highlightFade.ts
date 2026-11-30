export const HIGHLIGHT_FADE_MS = 100;

type AnimationWindow = Pick<
	Window,
	"performance" | "requestAnimationFrame" | "cancelAnimationFrame" | "setTimeout" | "clearTimeout"
>;

/** Fade emphasis away without tying its lifetime to a particular rendered element. */
export function startHighlightFade(
	window: AnimationWindow,
	onProgress: (strength: number) => void,
	onComplete: () => void,
): () => void {
	const started = window.performance.now();
	let active = true;
	let frame: number | undefined;
	let timeout: number | undefined;
	const cancel = () => {
		active = false;
		if (frame !== undefined) window.cancelAnimationFrame(frame);
		if (timeout !== undefined) window.clearTimeout(timeout);
	};
	const finish = () => {
		if (!active) return;
		cancel();
		onProgress(0);
		onComplete();
	};
	const step = () => {
		if (!active) return;
		const elapsed = window.performance.now() - started;
		if (elapsed >= HIGHLIGHT_FADE_MS) {
			finish();
			return;
		}
		onProgress(1 - Math.max(0, elapsed) / HIGHLIGHT_FADE_MS);
		if (active) frame = window.requestAnimationFrame(step);
	};
	onProgress(1);
	frame = window.requestAnimationFrame(step);
	// A hidden reader may stop receiving animation frames, but must still clean up.
	timeout = window.setTimeout(finish, HIGHLIGHT_FADE_MS);
	return cancel;
}
