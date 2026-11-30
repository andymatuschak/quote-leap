# Release checklist

Last updated: 2026-11-30. This MIT-licensed checkout is the candidate for public release. The GitHub repository is private during validation. Its history starts from a clean source snapshot.

## Release gates

- [x] **Set and smoke-test the minimum Obsidian version.** The maintainer selected 1.15.1 on 2026-11-27. The manifest, version map, and README agree. A fresh macOS vault exercised quote processing and undo, a native PDF citation and highlight, and EPUB citation navigation and refresh on that app version.
- [ ] **Pass the three-platform CI matrix.** The Bun workflow covers macOS, Windows, and Linux. Live Obsidian verification is scoped to macOS. Keep the exact Bun pin and frozen lockfile.
- [x] **Choose attributions for the two MIT packages without license files.** On 2026-09-24, the maintainer approved reconstructed Fred Chasen notices for this prototype: `marks-pane` (2017-2018) and `path-webpack` (2016-2017). Years span first publication through the bundled version, using the [marks-pane](https://registry.npmjs.org/marks-pane) and [path-webpack](https://registry.npmjs.org/path-webpack) registry histories. Generated notices retain a brief reconstruction label; this is an accepted project decision, not newly discovered upstream attribution.
- [x] **Start with clean release history.** The initial snapshot excludes the stray EPUB, old planning documents, test vaults, and generated files. Quote Leap uses the MIT License. Third-party notices include the original Obsidian template attribution and the bundled dependency notices.
- [x] **Complete the fresh-vault lifecycle smoke test on macOS.** Verified restart, workspace restore, disable and re-enable, and malformed-source handling with only the three `dist/` assets.
- [ ] **Get a small external beta.** Feedback from other operating systems and themes is welcome. Ask testers to review quotations against the source, since extraction and fuzzy matching remain heuristic.
- [ ] **Approve publication.** Make the clean GitHub repository public, publish the matching release and assets, and submit the plugin. Each external step needs explicit authorization.

## Verification to retain

November 30 lifecycle test:

- Installed the three assets from `d6f5c20` in a disposable vault on macOS 27.2.1 (arm64), Obsidian 1.15.1, and bundled PDF.js 5.3.34. A full app quit and relaunch restored the same note and PDF/EPUB panes. Both citations navigated and highlighted after reopening.
- Disabling the plugin cleared its editor action and PDF overlays. Re-enabling restored the action and both reader workflows. Invalid EPUB and PDF files produced error notices and preserved the note. A valid retry produced a citation, and undo restored the original note.

November 27 follow-up:

- Clean frozen install and `release:prepare` with Bun 1.3.14 on macOS arm64 passed 419 tests, notice validation, formatting, lint, type checking, and the full dependency audit. The dev-tool updates cleared the audit findings and CI now selects Node 22 for lint.
- Quote processing protects display math and raw HTML. The editor offers a per-directive **Process this quote** action. Regression tests cover note changes while selecting a source, one-transaction batch edits, click handling in code examples and raw Markdown, and duplicate hits that expand to the same citation.
- On Obsidian 1.15.1, a copy of the staged assets processed the clicked directive, preserved adjacent math, opened and highlighted the generated PDF citation, and undid the edit. The EPUB reader ignored a fenced citation example, retained highlights after renaming the companion note, and highlighted the revised passage after an EPUB was replaced at the same path.

September 24 audit:

- Clean macOS arm64 install with Bun 1.3.14 and the frozen lockfile; the entire `release:prepare` gate passed: 403 tests, zero failures, formatting/lint/type checks, notice coverage, build, and no reported dependency vulnerabilities. The staged bundle is about 637 KB, down about 44 KB after eliminating duplicate epub.js internals.
- Live Obsidian 1.14.2 checks and screenshot review: PDF emphasis returns to persistent highlights; EPUB navigation flashes the resolved passage, newest-click-wins behavior holds, and companion highlights clear/restore when the note switches files or becomes hidden/visible. Plugin disable/re-enable loads without errors. These checks used the development vault, not the fresh-vault release-install gate above.
- Removed fixed sleeps from the PDF manager lifecycle fixture; its debounced work is now driven and awaited explicitly. Twenty consecutive runs passed with the pinned Bun version.

`bun run release:prepare` runs notice coverage, formatting, lint, tests, type checking, the production build, dependency vulnerability checks, and version validation. It stages `main.js`, `manifest.json`, and `styles.css` in `dist/`; it does not upload them.

The automated suite covers:

- Whole-query matching, ambiguity, source semantics, sentence/paragraph expansion, and work limits.
- Directive boundaries and preservation of neighboring note content.
- PDF wrapping, hyphenation, ligatures, headers, columns, original-offset mapping, text anchors, and generated real-PDF fixtures.
- Native PDF overlay cleanup, delayed rendering, repeated navigation, companion changes, and highlight fading.
- EPUB resolved-target navigation, repeated clicks, and visible-companion behavior.
- Production CommonJS loading of the secure EPUB view, including epub.js module interoperability.
- Local path validation, archive limits, EPUB script/network restrictions, and citation parsing.

Automated DOM mocks and the development-only PDF.js cannot establish native Obsidian compatibility. Record the Obsidian version, OS, and bundled PDF.js version when doing reader checks. Do not check private books or real vault screenshots into the repository.

Reader smoke-test matrix:

| Check                                                    | EPUB                             | Vault PDF                                                     |
| -------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------- |
| Process a rough quote; compare inserted text with source | Required                         | Include line wrapping and hyphenation                         |
| Click, modifier-click, reuse, split, and repeat rapidly  | Required                         | Required                                                      |
| Emphasis fades back to faint companion highlighting      | Required                         | Required                                                      |
| Hide/switch/close the companion tab                      | Required                         | Required                                                      |
| Multi-paragraph/cross-page passage and repeated text     | Include body/endnote duplication | Include columns and page boundaries                           |
| Resize, zoom, theme, reload, source rename/modification  | Required                         | Include rotation, selection, search, and legacy links         |
| Unresolvable or ambiguous selector                       | No guessed highlight             | Ambiguous click: first match + notice; missing: page fallback |
| External source and workspace restart                    | Reopen citation explicitly       | System viewer; no companion overlay                           |

## Publication procedure

1. Complete the gates above. Review the full accumulated diff, not only the latest cleanup.
2. Keep `package.json`, `manifest.json`, and `versions.json` synchronized. Choose a plain `x.y.z` version; no leading `v` in the Git tag.
3. Run a clean frozen install with the pinned Bun version, then `bun run release:prepare`. Inspect the staged assets and retain the passing CI result for that commit.
4. With approval, publish a GitHub release whose tag exactly matches the manifest version. Attach `main.js`, `manifest.json`, and `styles.css` individually; no Python payload or custom installer is needed.
5. Replace the README's pre-release installation paragraph with release-download instructions.
6. Sign in to the [Obsidian Community directory](https://community.obsidian.md), link the owning GitHub account, and add the plugin. The directory reads the committed manifest on the default branch and requires the matching GitHub release.
7. Address automated review feedback with a new version/release. Announce only after installation succeeds.

This follows the current [submission guide](https://docs.obsidian.md/plugins/releasing/submit-plugin), [plugin requirements](https://docs.obsidian.md/community-directory/submission-requirements-for-plugins), and [developer policies](https://docs.obsidian.md/community-directory/developer-policies). Recheck these before publishing.

## Improvements after the first beta

Prioritize feedback and maintainability over a larger feature surface:

1. Add a short demo using original or clearly redistributable text, with one EPUB and one PDF example.
2. Make unresolved quotes easier to diagnose: distinguish ambiguity, weak matching, and safety limits without logging private source text. Do not add a candidate chooser until beta feedback shows it is needed.
3. Add integration coverage for more Obsidian versions, especially the native PDF adapter. Keep undocumented access isolated and preserve page-only fallback.
4. Consider cancellation/progress for long extraction batches if testers encounter delays.

Defer a custom PDF.js viewer, broad reader unification, OCR, transcription, and more elaborate matching optimizations. None is necessary to release the current focused workflow.
