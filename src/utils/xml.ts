/** Return an element's unprefixed, lower-case XML local name. */
export function elementLocalName(element: Element): string {
	const qualifiedName = element.localName || element.tagName;
	const separatorIndex = qualifiedName.lastIndexOf(":");
	return qualifiedName.slice(separatorIndex + 1).toLowerCase();
}

/** Find the first descendant with a local name, regardless of XML prefix. */
export function findElementByLocalName(root: ParentNode, name: string): Element | null {
	return findElementsByLocalName(root, name)[0] ?? null;
}

/** Find all descendants with a local name, regardless of XML prefix. */
export function findElementsByLocalName(root: ParentNode, name: string): Element[] {
	const expectedName = name.toLowerCase();
	return Array.from(root.querySelectorAll("*")).filter(
		(element) => elementLocalName(element) === expectedName,
	);
}

/** Find direct child elements by local name, regardless of XML prefix. */
export function childElementsByLocalName(root: Element, name: string): Element[] {
	const expectedName = name.toLowerCase();
	return Array.from(root.children).filter(
		(element) => elementLocalName(element) === expectedName,
	);
}
