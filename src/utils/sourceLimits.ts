const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_TEXT_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_QUOTED_PASSAGE_CHARACTERS = 16_384;
export const MAX_PROCESS_ALL_DIRECTIVES = 100;

export function requireSupportedSourceSize(size: number): void {
	if (size > MAX_SOURCE_BYTES) {
		throw new Error("Source files larger than 100 MB are not supported");
	}
}

export function requireSupportedTextSourceSize(size: number): void {
	if (size > MAX_TEXT_SOURCE_BYTES) {
		throw new Error("Text source files larger than 10 MB are not supported");
	}
}
