import { describe, it, expect } from "bun:test";
import { createSelector, encodeSelector, type TextQuoteSelector } from "./textQuoteSelector";

describe("textQuoteSelector", () => {
	describe("createSelector", () => {
		it("creates a selector with context", () => {
			const selector = createSelector("quick brown fox", "The ", " jumps over the lazy");

			expect(selector).toEqual({
				type: "TextQuoteSelector",
				exact: "quick brown fox",
				prefix: "The ",
				suffix: " jumps over the lazy",
			});
		});

		it("omits empty context", () => {
			const selector = createSelector("quick brown fox", "", "");

			expect(selector).toEqual({
				type: "TextQuoteSelector",
				exact: "quick brown fox",
				prefix: undefined,
				suffix: undefined,
			});
		});
	});

	describe("encodeSelector", () => {
		it("should encode basic selector with encoded parentheses", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "quick brown fox",
			};

			const encoded = encodeSelector(selector);

			// Uses %28 and %29 for outer parens to avoid markdown link syntax conflicts
			expect(encoded).toBe("#selector%28type=TextQuoteSelector,exact=quick%20brown%20fox%29");
		});

		it("should encode selector with prefix and suffix", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "quick brown fox",
				prefix: "The ",
				suffix: " jumps over",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toContain("type=TextQuoteSelector");
			expect(encoded).toContain("exact=quick%20brown%20fox");
			expect(encoded).toContain("prefix=The%20");
			expect(encoded).toContain("suffix=%20jumps%20over");
			// Uses encoded parentheses
			expect(encoded).toMatch(/^#selector%28/);
			expect(encoded).toMatch(/%29$/);
		});

		it("should encode special characters in exact text", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "text with, commas & special chars!",
			};

			const encoded = encodeSelector(selector);

			// encodeURIComponent encodes: space, comma, &, but NOT !
			expect(encoded).toContain("exact=text%20with%2C%20commas%20%26%20special%20chars!");
		});

		it("should encode parentheses correctly", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "text (with parentheses)",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toContain("exact=text%20%28with%20parentheses%29");
			// Verify parentheses in the exact value are encoded (but selector() wrapper has them)
			const exactPart = encoded.match(/exact=([^,)]+)/)?.[1];
			expect(exactPart).not.toContain("(");
			expect(exactPart).not.toContain(")");
		});

		it("should encode hash symbols", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "text #with hash",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toContain("exact=text%20%23with%20hash");
		});

		it("should encode equals signs", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "text = equals",
			};

			const encoded = encodeSelector(selector);

			// Space before = is also encoded
			expect(encoded).toContain("exact=text%20%3D%20equals");
		});

		it("should handle empty exact text", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toBe("#selector%28type=TextQuoteSelector,exact=%29");
		});

		it("should handle unicode characters", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "café résumé",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toContain("exact=caf%C3%A9%20r%C3%A9sum%C3%A9");
		});

		it("replaces unpaired UTF-16 surrogates instead of throwing", () => {
			const encoded = encodeSelector({
				type: "TextQuoteSelector",
				exact: "before\ud800after\udc00",
			});

			expect(encoded).toContain("exact=before%EF%BF%BDafter%EF%BF%BD");
		});

		it("should format selector parts correctly", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "test",
				prefix: "before ",
				suffix: " after",
			};

			const encoded = encodeSelector(selector);

			// Should have all parts separated by commas (parens are encoded as %28/%29)
			const matchResult = encoded.match(/selector%28(.+)%29/);
			expect(matchResult).not.toBeNull();
			if (!matchResult || !matchResult[1]) return; // TypeScript guard
			const parts = matchResult[1].split(",");
			expect(parts).toHaveLength(4);
			expect(parts[0]).toBe("type=TextQuoteSelector");
			expect(parts[1]).toContain("exact=");
			expect(parts[2]).toContain("prefix=");
			expect(parts[3]).toContain("suffix=");
		});

		it("should only include prefix when present", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "test",
				suffix: " after",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).not.toContain("prefix=");
			expect(encoded).toContain("suffix=");
		});

		it("should only include suffix when present", () => {
			const selector: TextQuoteSelector = {
				type: "TextQuoteSelector",
				exact: "test",
				prefix: "before ",
			};

			const encoded = encodeSelector(selector);

			expect(encoded).toContain("prefix=");
			expect(encoded).not.toContain("suffix=");
		});
	});
});
