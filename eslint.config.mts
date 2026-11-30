import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig(
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mts", "manifest.json"],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: [".json"],
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		files: ["**/*.ts"],
		rules: { "@typescript-eslint/no-require-imports": "error" },
	},
	globalIgnores([
		"node_modules/**",
		"dist/**",
		"test-vault/**",
		".conductor/**",
		"bun.lock",
		"version-bump.mjs",
		"versions.json",
		"main.js",
	]),
);
