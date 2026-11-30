import type QuoteLeapPlugin from "../main";
import { processAllQuotes, canProcessAllQuotes } from "./processAllQuotes";
import { processQuoteUnderCursor, canProcessQuoteUnderCursor } from "./processQuoteUnderCursor";

export function registerCommands(plugin: QuoteLeapPlugin): void {
	plugin.addCommand({
		id: "process-all-quotes",
		name: "Process all quotes",
		checkCallback: (checking: boolean) => {
			if (canProcessAllQuotes(plugin)) {
				if (!checking) {
					void processAllQuotes(plugin);
				}
				return true;
			}
			return false;
		},
	});

	plugin.addCommand({
		id: "process-quote-under-cursor",
		name: "Process current quote",
		checkCallback: (checking: boolean) => {
			if (canProcessQuoteUnderCursor(plugin)) {
				if (!checking) {
					void processQuoteUnderCursor(plugin);
				}
				return true;
			}
			return false;
		},
	});
}
