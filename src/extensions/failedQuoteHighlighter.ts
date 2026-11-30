import { StateField, StateEffect } from "@codemirror/state";
import { ViewPlugin, ViewUpdate, Decoration, DecorationSet, EditorView } from "@codemirror/view";

/**
 * Effect to set the ranges of failed quotes
 */
export const setFailedQuotes = StateEffect.define<Array<{ from: number; to: number }>>();

/**
 * Effect to clear all failed quote highlights
 */
export const clearFailedQuotes = StateEffect.define<void>();

/**
 * State field that stores the failed quote ranges (not decorations)
 */
export const failedRangesField = StateField.define<Array<{ from: number; to: number }>>({
	create() {
		return [];
	},
	update(ranges, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setFailedQuotes)) {
				return effect.value;
			}
			if (effect.is(clearFailedQuotes)) {
				return [];
			}
		}
		// Map ranges through document changes
		if (tr.docChanged && ranges.length > 0) {
			const mapped = ranges
				.map((r) => ({
					from: tr.changes.mapPos(r.from),
					to: tr.changes.mapPos(r.to),
				}))
				.filter((r) => r.from < r.to);
			return mapped;
		}
		return ranges;
	},
});

/** Decoration mark for failed quotes. */
const failedQuoteMark = Decoration.mark({
	class: "quote-leap-failed-quote",
});

/**
 * ViewPlugin that creates decorations from the stored ranges
 */
const failedQuoteDecorationPlugin = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;

		constructor(view: EditorView) {
			this.decorations = this.buildDecorations(view);
		}

		update(update: ViewUpdate) {
			// Rebuild decorations if document changed or our effects were dispatched
			if (
				update.docChanged ||
				update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(setFailedQuotes) || e.is(clearFailedQuotes)),
				)
			) {
				this.decorations = this.buildDecorations(update.view);
			}
		}

		buildDecorations(view: EditorView): DecorationSet {
			const ranges = view.state.field(failedRangesField);
			if (ranges.length === 0) {
				return Decoration.none;
			}
			const decorations = ranges.map((r) => failedQuoteMark.range(r.from, r.to));
			return Decoration.set(decorations, true);
		}
	},
	{
		decorations: (v) => v.decorations,
	},
);

/**
 * Extension bundle for failed quote highlighting
 * CSS styles are in styles.css
 */
export const failedQuoteHighlighter = [failedRangesField, failedQuoteDecorationPlugin];
