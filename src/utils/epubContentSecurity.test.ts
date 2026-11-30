import { describe, expect, it } from "bun:test";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import {
	EPUB_CONTENT_SECURITY_POLICY,
	secureEpubContentDocument,
	secureEpubIframe,
} from "./epubContentSecurity";
import { childElementsByLocalName } from "./xml";

function parseXhtml(source: string): Document {
	return new LinkedomDOMParser().parseFromString(source, "text/xml") as unknown as Document;
}

describe("secureEpubContentDocument", () => {
	it("puts a restrictive policy before remotely loadable resources", () => {
		const document = parseXhtml(`<html xmlns="http://www.w3.org/1999/xhtml">
			<head><link rel="stylesheet" href="https://example.com/book.css"/></head>
			<body><img src="https://example.com/tracker.png"/></body>
		</html>`);

		secureEpubContentDocument(document);

		const head = childElementsByLocalName(document.documentElement, "head")[0];
		const policy = head?.firstElementChild;
		expect(policy?.localName).toBe("meta");
		expect(policy?.getAttribute("http-equiv")).toBe("Content-Security-Policy");
		expect(policy?.getAttribute("content")).toBe(EPUB_CONTENT_SECURITY_POLICY);
		expect(EPUB_CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
		expect(EPUB_CONTENT_SECURITY_POLICY).toContain("style-src 'unsafe-inline' blob: data:");
		expect(EPUB_CONTENT_SECURITY_POLICY).toContain("img-src blob: data:");
		expect(EPUB_CONTENT_SECURITY_POLICY).toContain("font-src blob: data:");
	});

	it("creates a head when an EPUB document omits one", () => {
		const document = parseXhtml(
			`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Text</p></body></html>`,
		);

		secureEpubContentDocument(document);

		const [head] = childElementsByLocalName(document.documentElement, "head");
		expect(head?.firstElementChild?.getAttribute("content")).toBe(EPUB_CONTENT_SECURITY_POLICY);
		expect(document.documentElement.firstElementChild).toBe(head ?? null);
	});

	it("overwrites a spoofed marker and stays idempotent", () => {
		const document = parseXhtml(`<html xmlns="http://www.w3.org/1999/xhtml"><head>
			<meta data-quote-leap-content-policy="network-block" http-equiv="Content-Security-Policy" content="default-src *"/>
			<meta data-quote-leap-content-policy="duplicate" content="default-src *"/>
		</head><body/></html>`);

		secureEpubContentDocument(document);
		secureEpubContentDocument(document);

		const [head] = childElementsByLocalName(document.documentElement, "head");
		const policies = Array.from(head?.children ?? []).filter((element) =>
			element.hasAttribute("data-quote-leap-content-policy"),
		);
		expect(policies).toHaveLength(1);
		expect(policies[0]?.getAttribute("content")).toBe(EPUB_CONTENT_SECURITY_POLICY);
	});

	it("removes meta refresh navigation before serialization", () => {
		const document = parseXhtml(`<html xmlns="http://www.w3.org/1999/xhtml"><head>
			<meta http-equiv="REFRESH" content="0; url=https://example.com/tracker"/>
		</head><body/></html>`);

		secureEpubContentDocument(document);

		expect(document.querySelector('meta[http-equiv="REFRESH"]')).toBeNull();
	});

	it("leaves non-HTML roots intact for iframe-level enforcement", () => {
		const document = parseXhtml(
			`<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/cover.png"/></svg>`,
		);

		secureEpubContentDocument(document);

		expect(document.documentElement.localName).toBe("svg");
		expect(document.documentElement.firstElementChild?.localName).toBe("image");
	});
});

describe("secureEpubIframe", () => {
	it("sets the browser-enforced policy before iframe content is assigned", () => {
		const document = parseXhtml(`<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>`);
		const iframe = document.createElementNS(
			"http://www.w3.org/1999/xhtml",
			"iframe",
		) as unknown as HTMLIFrameElement;

		secureEpubIframe(iframe);

		expect(iframe.getAttribute("csp")).toBe(EPUB_CONTENT_SECURITY_POLICY);
		expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
	});
});
