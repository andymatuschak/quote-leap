import { cp, mkdir, readFile, rm } from "fs/promises";
import { join } from "path";

interface PackageMetadata {
	version: string;
}

interface ManifestMetadata {
	version: string;
	minAppVersion: string;
}

const packageMetadata = JSON.parse(await readFile("package.json", "utf8")) as PackageMetadata;
const manifest = JSON.parse(await readFile("manifest.json", "utf8")) as ManifestMetadata;
const versions = JSON.parse(await readFile("versions.json", "utf8")) as Record<string, string>;

if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
	throw new Error("manifest.json version must use x.y.z format");
}
if (packageMetadata.version !== manifest.version) {
	throw new Error("package.json and manifest.json versions do not match");
}
if (versions[manifest.version] !== manifest.minAppVersion) {
	throw new Error("versions.json does not match the manifest version and minimum app version");
}

const releaseFiles = ["main.js", "manifest.json", "styles.css"];
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });

for (const file of releaseFiles) {
	await cp(file, join("dist", file));
}
