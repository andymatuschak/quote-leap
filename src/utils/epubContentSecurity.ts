import { childElementsByLocalName, elementLocalName, findElementsByLocalName } from "./xml";

const POLICY_MARKER = "data-quote-leap-content-policy";

/**
 * Keep archived book assets available while preventing EPUB content from fetching
 * network or host resources inside the reader iframe.
 */
export const EPUB_CONTENT_SECURITY_POLICY = [
	"default-src 'none'",
	"script-src 'none'",
	"style-src 'unsafe-inline' blob: data:",
	"img-src blob: data:",
	"font-src blob: data:",
	"media-src blob: data:",
	"connect-src 'none'",
	"object-src 'none'",
	"frame-src 'none'",
	"child-src 'none'",
	"worker-src 'none'",
	"form-action 'none'",
].join("; ");

/** Apply the policy at the browser boundary, before epub.js assigns iframe content. */
export function secureEpubIframe(iframe: HTMLIFrameElement): void {
	iframe.setAttribute("csp", EPUB_CONTENT_SECURITY_POLICY);
	iframe.setAttribute("referrerpolicy", "no-referrer");
}

/** Add Quote Leap's CSP before a spine document is serialized into its iframe. */
export function secureEpubContentDocument(document: Document): void {
	const root = document.documentElement;
	if (!root) return;
	for (const meta of findElementsByLocalName(document, "meta")) {
		if (meta.getAttribute("http-equiv")?.toLowerCase() === "refresh") meta.remove();
	}
	if (elementLocalName(root) !== "html") return;

	let head = childElementsByLocalName(root, "head")[0];
	if (!head) {
		head = document.createElementNS(root.namespaceURI, "head");
		const body = childElementsByLocalName(root, "body")[0] ?? null;
		root.insertBefore(head, body);
	}

	const markedPolicies = Array.from(head.children).filter((element) =>
		element.hasAttribute(POLICY_MARKER),
	);
	const policy = markedPolicies.shift() ?? document.createElementNS(head.namespaceURI, "meta");
	for (const duplicate of markedPolicies) duplicate.remove();

	policy.setAttribute(POLICY_MARKER, "network-block");
	policy.setAttribute("http-equiv", "Content-Security-Policy");
	policy.setAttribute("content", EPUB_CONTENT_SECURITY_POLICY);
	head.insertBefore(policy, head.firstChild);
}
