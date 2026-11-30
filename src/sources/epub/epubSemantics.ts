/** Broad structural role of text in an EPUB publication. */
export type EpubContentCategory =
	| "bodymatter"
	| "frontmatter"
	| "backmatter"
	| "navigation"
	| "unknown";

/** EPUB semantics active for a piece of extracted text. */
export interface EpubContentSemantics {
	category: EpubContentCategory;
	epubTypes: string[];
	roles: string[];
}

const NOTE_TYPES = new Set([
	"endnote",
	"endnotes",
	"footnote",
	"footnotes",
	"note",
	"notes",
	"noteref",
	"rearnote",
	"rearnotes",
]);
const NOTE_ROLES = new Set(["doc-endnote", "doc-endnotes", "doc-footnote", "doc-noteref"]);
const NAVIGATION_TYPES = new Set(["landmarks", "page-list", "toc"]);
const NAVIGATION_ROLES = new Set(["doc-pagelist", "doc-toc"]);

export function semanticLocalName(value: string): string {
	const separatorIndex = value.lastIndexOf(":");
	return (separatorIndex >= 0 ? value.slice(separatorIndex + 1) : value).toLowerCase();
}

export function classifyEpubSemantics(
	epubTypes: readonly string[],
	roles: readonly string[],
): EpubContentCategory {
	const typeNames = epubTypes.map(semanticLocalName);
	const roleNames = roles.map((role) => role.toLowerCase());

	if (
		typeNames.some((type) => NAVIGATION_TYPES.has(type)) ||
		roleNames.some((role) => NAVIGATION_ROLES.has(role))
	) {
		return "navigation";
	}
	if (
		typeNames.includes("backmatter") ||
		typeNames.some((type) => NOTE_TYPES.has(type)) ||
		roleNames.some((role) => NOTE_ROLES.has(role))
	) {
		return "backmatter";
	}
	if (typeNames.includes("frontmatter")) return "frontmatter";
	if (typeNames.includes("bodymatter")) return "bodymatter";
	return "unknown";
}
