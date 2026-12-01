# Release checklist

- [ ] Keep the version in `package.json`, `manifest.json`, and `versions.json` in sync.
- [ ] Run `bun install --frozen-lockfile` and `bun run release:prepare` with the Bun version pinned in `package.json`. Confirm CI passes on macOS, Windows, and Linux.
- [ ] Install the three files from `dist/` in a disposable vault and run the checks below in Obsidian.
- [ ] Create a GitHub release whose tag matches the manifest version (for example, `1.2.3`). Attach `main.js`, `manifest.json`, and `styles.css` individually.
- [ ] Install the published release through BRAT in a disposable vault and confirm Quote Leap loads.

## Obsidian smoke test

Use the minimum supported Obsidian version from `manifest.json` and test with synthetic or redistributable source files.

- Process a single quote and a batch. Compare the excerpts with their sources, then undo the changes. Check that unresolved directives stay in the note.
- Follow citations to a vault Markdown note, a searchable vault PDF, and a DRM-free EPUB. Check that each opens the right passage. For PDFs, try columns and hyphenated text. For PDF and EPUB, check that the clicked highlight fades back to the persistent highlight.
- Switch or close the companion note and confirm its highlights clear. Restart Obsidian and check that reopened citations work. Disable and re-enable Quote Leap to check that its controls and highlights are removed and restored.
- Try an unreadable source and an unresolved citation. Check that the source error leaves the note intact and that a failed PDF passage lookup still opens the cited page.
