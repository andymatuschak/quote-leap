/**
 * W3C Web Annotation TextQuoteSelector
 */
export interface TextQuoteSelector {
	type: "TextQuoteSelector";
	exact: string;
	prefix?: string;
	suffix?: string;
}

/**
 * Create a selector from exact source text and optional surrounding context.
 */
export function createSelector(exact: string, prefix?: string, suffix?: string): TextQuoteSelector {
	return {
		type: "TextQuoteSelector",
		exact,
		prefix: prefix || undefined,
		suffix: suffix || undefined,
	};
}

/**
 * Encode a value for use in selector fragment
 *
 * Quote Leap serializes the W3C TextQuoteSelector data model into a custom URI
 * fragment: #selector(type=TextQuoteSelector,exact=...,prefix=...,suffix=...)
 *
 * Structural characters that must be percent-encoded in values to avoid conflicts:
 * - `(` and `)` - structural delimiters (RFC 3986 "sub-delims", not encoded by encodeURIComponent)
 * - `,` - parameter separator (encoded by encodeURIComponent as %2C)
 * - `=` - key-value separator (encoded by encodeURIComponent as %3D)
 * - `#` - fragment delimiter (encoded by encodeURIComponent as %23)
 * - Space and other reserved characters (encoded by encodeURIComponent)
 *
 * We use encodeURIComponent for standard URL encoding, then explicitly encode
 * parentheses since they're structural delimiters in our fragment format but
 * encodeURIComponent leaves them unencoded per RFC 3986.
 */
function replaceUnpairedSurrogates(str: string): string {
	let wellFormed = "";
	for (let index = 0; index < str.length; index++) {
		const codeUnit = str.charCodeAt(index);
		if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
			const next = str.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				wellFormed += str.slice(index, index + 2);
				index++;
			} else {
				wellFormed += "\ufffd";
			}
		} else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
			wellFormed += "\ufffd";
		} else {
			wellFormed += str.charAt(index);
		}
	}
	return wellFormed;
}

function encodeValue(str: string): string {
	const encoded = encodeURIComponent(replaceUnpairedSurrogates(str));
	return encoded.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/**
 * Encode a TextQuoteSelector as a URL fragment
 *
 * Format: #selector(type=TextQuoteSelector,exact=...,prefix=...,suffix=...)
 *
 * Note: The outer parentheses are also percent-encoded to avoid conflicts with
 * markdown link syntax [text](url) which would otherwise eat the closing ).
 */
export function encodeSelector(selector: TextQuoteSelector): string {
	const parts: string[] = [`type=TextQuoteSelector`, `exact=${encodeValue(selector.exact)}`];

	if (selector.prefix) {
		parts.push(`prefix=${encodeValue(selector.prefix)}`);
	}

	if (selector.suffix) {
		parts.push(`suffix=${encodeValue(selector.suffix)}`);
	}

	// Use %28 and %29 for outer parens to avoid markdown link syntax conflicts
	return `#selector%28${parts.join(",")}%29`;
}
