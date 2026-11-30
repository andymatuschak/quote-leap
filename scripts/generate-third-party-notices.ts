import { build } from "bun";
import { readFile, writeFile } from "fs/promises";
import { resolve } from "path";
import { externalPackages } from "./buildConfig";

interface PackageMetadata {
	name: string;
	version: string;
	license?: string;
	repository?: string | { url?: string };
	homepage?: string;
}

interface NoticeSpec {
	name: string;
	licenseFiles?: string[];
	transform?: (text: string) => string;
	customLicense?: string;
	provenance?: string;
}

// These two packages declare MIT but ship no license file. Their reconstructed
// attributions were approved by Quote Leap's maintainer; years span first publication
// through the bundled version, as recorded in the npm registry's `time` metadata.
const MIT_TERMS = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const packages: NoticeSpec[] = [
	{ name: "epubjs", licenseFiles: ["license"] },
	{ name: "localforage", licenseFiles: ["LICENSE"] },
	{
		name: "jszip",
		licenseFiles: ["LICENSE.markdown"],
		transform: (text) => text.split("GPL version 3", 1)[0]!.trim(),
	},
	{ name: "pako", licenseFiles: ["LICENSE", "lib/zlib/README"] },
	{ name: "d", licenseFiles: ["LICENSE"] },
	{ name: "es5-ext", licenseFiles: ["LICENSE"] },
	{ name: "inherits", licenseFiles: ["LICENSE"] },
	{ name: "type", licenseFiles: ["LICENSE"] },
	{ name: "@xmldom/xmldom", licenseFiles: ["LICENSE"] },
	{ name: "approx-string-match", licenseFiles: ["LICENSE"] },
	{ name: "core-util-is", licenseFiles: ["LICENSE"] },
	{ name: "event-emitter", licenseFiles: ["LICENSE"] },
	{ name: "immediate", licenseFiles: ["LICENSE.txt"] },
	{
		name: "isarray",
		licenseFiles: ["README.md"],
		transform: (text) => text.slice(text.indexOf("## License") + "## License".length).trim(),
	},
	{ name: "lie", licenseFiles: ["license.md"] },
	{ name: "lodash", licenseFiles: ["LICENSE"] },
	{
		name: "marks-pane",
		customLicense: `Copyright (c) 2017-2018 Fred Chasen\n\n${MIT_TERMS}`,
		provenance:
			"Reconstructed from the package's MIT declaration, author metadata, and publication history; " +
			"not an upstream-supplied copyright notice.",
	},
	{
		name: "path-webpack",
		customLicense: `Copyright (c) 2016-2017 Fred Chasen\n\n${MIT_TERMS}`,
		provenance:
			"Reconstructed from the package's MIT declaration, author metadata, and publication history; " +
			"not an upstream-supplied copyright notice.",
	},
	{ name: "process-nextick-args", licenseFiles: ["license.md"] },
	{ name: "readable-stream", licenseFiles: ["LICENSE"] },
	{ name: "safe-buffer", licenseFiles: ["LICENSE"] },
	{ name: "setimmediate", licenseFiles: ["LICENSE.txt"] },
	{ name: "string_decoder", licenseFiles: ["LICENSE"] },
	{ name: "util-deprecate", licenseFiles: ["LICENSE"] },
];

async function bundledPackageNames(): Promise<string[]> {
	const result = await build({
		entrypoints: ["src/main.ts"],
		format: "cjs",
		target: "node",
		external: externalPackages,
		sourcemap: "external",
	});
	if (!result.success) throw new Error("Could not audit the bundled dependency graph");

	const sourcemap = result.outputs.find((output) => output.kind === "sourcemap");
	if (!sourcemap) throw new Error("The dependency audit build did not produce a source map");
	const { sources } = (await sourcemap.json()) as { sources: string[] };
	const names = new Set<string>();
	for (const sourcePath of sources) {
		const source = sourcePath.replaceAll("\\", "/");
		const marker = "node_modules/";
		const markerIndex = source.lastIndexOf(marker);
		if (markerIndex < 0) continue;
		const parts = source.slice(markerIndex + marker.length).split("/");
		const name = parts[0]?.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
		if (name) names.add(name);
	}
	return [...names].sort();
}

async function verifyNoticeCoverage(): Promise<void> {
	const bundled = await bundledPackageNames();
	const configured = packages.map(({ name }) => name).sort();
	const missing = bundled.filter((name) => !configured.includes(name));
	const obsolete = configured.filter((name) => !bundled.includes(name));
	if (missing.length === 0 && obsolete.length === 0) return;

	throw new Error(
		[
			"Third-party notice configuration does not match the production bundle.",
			missing.length > 0 ? `Missing: ${missing.join(", ")}` : "",
			obsolete.length > 0 ? `No longer bundled: ${obsolete.join(", ")}` : "",
		]
			.filter(Boolean)
			.join(" "),
	);
}

function repositoryUrl(metadata: PackageMetadata): string {
	const repository =
		typeof metadata.repository === "string" ? metadata.repository : metadata.repository?.url;
	return repository ?? metadata.homepage ?? `https://www.npmjs.com/package/${metadata.name}`;
}

async function packageNotice(spec: NoticeSpec): Promise<string> {
	const packageRoot = resolve("node_modules", spec.name);
	const metadata = JSON.parse(
		await readFile(resolve(packageRoot, "package.json"), "utf8"),
	) as PackageMetadata;
	let license = spec.customLicense;
	if (!license) {
		const texts = await Promise.all(
			(spec.licenseFiles ?? []).map((file) => readFile(resolve(packageRoot, file), "utf8")),
		);
		license = texts.join("\n\n").trim();
	}
	if (!license) throw new Error(`No license text configured for ${spec.name}`);
	if (spec.transform) license = spec.transform(license);

	return [
		"================================================================================",
		`${metadata.name}@${metadata.version}`,
		`Declared license: ${metadata.license ?? "See notice below"}`,
		`Source: ${repositoryUrl(metadata)}`,
		"================================================================================",
		...(spec.provenance ? [spec.provenance, ""] : []),
		license.trim().replaceAll("\r\n", "\n"),
	].join("\n");
}

const templateNotice = `================================================================================
Obsidian Sample Plugin development scaffolding
Declared license: 0BSD
Source: https://github.com/obsidianmd/obsidian-sample-plugin
================================================================================
Copyright (C) 2020-2025 by Dynalist Inc.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

const heading = [
	"THIRD-PARTY SOFTWARE NOTICES AND LICENSES",
	"",
	"These notices cover development scaffolding and bundled dependencies.",
	"The dependency entries are generated from installed package metadata and license",
	"files, with reconstructed notices labeled where upstream license files are unavailable.",
	"Do not edit this file by hand.",
].join("\n");
await verifyNoticeCoverage();
const notices = await Promise.all(packages.map(packageNotice));
const generated = `${[heading, templateNotice, ...notices].join("\n\n")}\n`;

const outputPath = "THIRD_PARTY_NOTICES.txt";
if (process.argv.includes("--check")) {
	let existing = "";
	try {
		existing = (await readFile(outputPath, "utf8")).replaceAll("\r\n", "\n");
	} catch {
		// Report the same actionable error for a missing or stale file.
	}
	if (existing !== generated) {
		throw new Error(`Run 'bun run notices:generate' to update ${outputPath}`);
	}
} else {
	await writeFile(outputPath, generated);
}
