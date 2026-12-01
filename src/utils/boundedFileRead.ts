import { open } from "fs/promises";

/** Read one regular file through a stable handle, rejecting growth and applying an optional size limit. */
export async function readBoundedRegularFile(
	path: string,
	requireSupportedSize?: (size: number) => void,
): Promise<ArrayBuffer> {
	const file = await open(path, "r");
	try {
		const metadata = await file.stat();
		if (!metadata.isFile()) throw new Error("Source is not a regular file");
		requireSupportedSize?.(metadata.size);

		const result = new Uint8Array(metadata.size);
		let bytesRead = 0;
		while (bytesRead < result.length) {
			const read = await file.read(result, bytesRead, result.length - bytesRead, bytesRead);
			if (read.bytesRead === 0) break;
			bytesRead += read.bytesRead;
		}

		const growthProbe = new Uint8Array(1);
		if ((await file.read(growthProbe, 0, 1, bytesRead)).bytesRead > 0) {
			throw new Error("Source changed while it was being read");
		}
		return bytesRead === result.length ? result.buffer : result.slice(0, bytesRead).buffer;
	} finally {
		await file.close();
	}
}
