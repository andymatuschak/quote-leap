import { pathToFileURL } from "url";

function encodePathSegment(segment: string): string {
	return encodeURIComponent(segment)
		.replace(/!/g, "%21")
		.replace(/'/g, "%27")
		.replace(/\(/g, "%28")
		.replace(/\)/g, "%29")
		.replace(/\*/g, "%2A");
}

/** Create a portable link destination for a vault-relative or external source path. */
export function sourceUri(path: string, locationType: "vault" | "external"): string {
	if (locationType === "vault") {
		return path.split("/").map(encodePathSegment).join("/");
	}

	// Node handles platform-specific drive letters and UNC paths. Parentheses are
	// additionally escaped because Markdown otherwise treats them as delimiters.
	return pathToFileURL(path).href.replace(/\(/g, "%28").replace(/\)/g, "%29");
}
