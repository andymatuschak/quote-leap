# Quote Leap contributor notes

Quote Leap is a desktop-only Obsidian plugin written in TypeScript and bundled with Bun.

## Scope

- Keep the plugin local-first: no telemetry, content uploads, or remote code.
- Access files outside the vault only after the user selects one or clicks an external citation.
- Preserve unresolved or ambiguous `quote` directives instead of guessing.
- Keep EPUB matching, link navigation, and companion-note highlights consistent.
- PDF extraction uses Obsidian's public `loadPdfJs` API. New citations use shared text-quote selectors with a native page fallback; keep cleaned-text offsets mapped to original, unnormalized text items for disjoint highlights. Preserve legacy page/selection links. The PDF.js npm dependency is for tests only; never bundle another worker or fetch one from a CDN.
- Keep native PDF internals inside `nativePdfAdapter.ts`. Never rewrite its text layer or PDF bytes. File revisions invalidate anchor caches; viewer changes dispose overlays. Keep text-selector ties explicit: an explicit PDF link click previews the first equally good match with a notice, but ambiguous links do not create automatic companion highlights. Page hints never break ties.

## Commands

```bash
bun install --frozen-lockfile
bun run dev
bun run check
bun run release:prepare
```

`bun run check` is the release gate: formatting, lint, tests, type-checking, and the production bundle must all pass. `release:prepare` copies the three Community Plugin assets into `dist/` after validating version metadata.

## Release constraints

- Do not commit `main.js`, `dist/`, test vault contents, or dependency folders.
- Keep `package.json`, `manifest.json`, and `versions.json` versions synchronized.
- GitHub release tags must exactly match `manifest.json` without a leading `v`.
- Attach `main.js`, `manifest.json`, and `styles.css` as individual release assets.
- Keep epub.js pinned: the secure reader subclasses one internal view, so rerun the reader/network smoke test before upgrading it.
- Keep real-PDF regression tests self-contained. Use original generated fixtures, never private or copyrighted books. Validate PDF citations in the live Obsidian viewer as well as the development test engine.
- Before live UI tests, snapshot the complete workspace layout. Track each test-created leaf explicitly and close only those leaves; never infer cleanup targets from an incomplete inventory. Obsidian leaf-iteration callbacks must return nothing unless intentionally stopping iteration.
- Do not publish, tag, push, or submit to the Obsidian directory without explicit authorization.
