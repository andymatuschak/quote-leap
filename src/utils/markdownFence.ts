export interface MarkdownFence {
	character: "`" | "~";
	length: number;
}

/** Parse a CommonMark fenced-code opener. */
export function openingFence(line: string): MarkdownFence | null {
	const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
	const marker = match?.[1];
	if (!marker) return null;

	// Backtick info strings cannot themselves contain backticks.
	if (marker[0] === "`" && match[2]?.includes("`")) return null;
	return { character: marker[0] as "`" | "~", length: marker.length };
}

/** A closer uses the same marker, at least the opener's length, then whitespace only. */
export function closesFence(line: string, fence: MarkdownFence): boolean {
	const match = line.match(/^ {0,3}(`{3,}|~{3,})[\t ]*$/);
	const marker = match?.[1];
	return marker !== undefined && marker[0] === fence.character && marker.length >= fence.length;
}
