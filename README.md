# Quote Leap

Quote Leap is a desktop [Obsidian](https://obsidian.md) plugin for quoting a book or paper while you take notes. Type or dictate a few words from the passage, choose the source file, and Quote Leap replaces your rough wording with a blockquote from the source. The ↗ link takes you back to where those words came from.

When you open a cited EPUB or vault PDF beside your note, the reader highlights the passages linked from that note. Click a citation to jump to its passage and see it briefly emphasized.

Quote Leap is experimental and was primarily implemented by coding agents. Check inserted quotations against the source before relying on them.

## Installation

Requires **Obsidian 1.15.1 or newer on desktop**.

Quote Leap is currently pre-release. To try it from a source checkout, follow the [build instructions](#development) and run `bun run release:prepare`. The three install files will be in `dist/`. Once published, the same files will be available as individual downloads from [GitHub Releases](https://github.com/andymatuschak/quote-leap/releases).

1. Put `main.js`, `manifest.json`, and `styles.css` in `.obsidian/plugins/quote-leap/` inside your vault.
2. Restart Obsidian. Under **Settings → Community plugins**, enable community plugins if needed, then enable **Quote Leap**.
3. Open a note in the editor and try the example below.

After the Community Plugins listing goes live, you can search for **Quote Leap** under **Settings → Community plugins → Browse**, then install and enable it there. [Obsidian’s installation guide](https://obsidian.md/help/community-plugins)

## Try it

Create an Obsidian note called `Reading` and paste in this sample text:

```text
Readers often mark passages so they can return to them later. A useful mark gives you a way back to the passage and the ideas around it.
```

In a second note, start a paragraph with this rough quotation:

```text
quote readers mark passages so they can return to them later
```

Click **Process this quote** beside the paragraph, or put the cursor in it and run **Quote Leap: Process current quote** from the command palette. Choose **Browse vault** and select `Reading.md`. You'll get the full sentence with a citation arrow at the end:

> Readers often mark passages so they can return to them later. ↗

Try the same workflow with a DRM-free EPUB or searchable PDF to see passage navigation and highlighting. Plain-text and Markdown citations open the file using Obsidian’s ordinary link behavior.

## Capturing quotes

- Start the paragraph with `quote` and put the first words on the same line. Wrapped continuation lines work. A blank line or a new Markdown block ends the directive.
- Use `quote paragraph` to capture the whole source paragraph. The default is to expand to complete sentences.
- Use **Quote Leap: Process all quotes** to match up to 100 directives in the current note against one source file. Successful replacements are applied in one undoable edit.
- Choose **Browse vault** for a vault file or **Browse system** to select a source elsewhere on your computer.
- Leave a blank line between your rough quote and any commentary you add.

Matching considers the full text of the directive and tolerates ordinary spelling and transcription errors, including some omitted, added, split, or merged words. Give it at least three words. More distinctive wording helps if the phrase is common or repeated.

If there’s no credible match, several competitive matches, or the work limit is reached, the directive stays in your note and is marked as unresolved. Try more surrounding words, correct a mistranscription, or select the edition you were reading. In a structured EPUB, a sole main-text match can win over duplicates identified as notes or other ancillary material.

Fenced code, frontmatter, tables, display math, raw HTML blocks, and comments are skipped. Quote Leap works with text you write or dictate into Obsidian. Use your usual dictation tool to get words into the note.

## Following citations

| Source                      | Where the citation opens                                       |
| --------------------------- | -------------------------------------------------------------- |
| DRM-free EPUB               | Quote Leap’s built-in EPUB reader, at the passage it resolves. |
| Searchable PDF in the vault | Obsidian’s native PDF viewer, at the passage it resolves.      |
| PDF outside the vault       | The system viewer. Page navigation depends on that viewer.     |
| Markdown or plain text      | Obsidian’s ordinary file-link behavior.                        |

For EPUBs and anchored vault PDFs, a click in Live Preview or Reading view reuses an existing reader or opens a vertical split. Use **Cmd/Ctrl-click** for a new tab. Use **Cmd+Option-click** on macOS or **Ctrl+Alt-click** on Windows and Linux for a new split. In Source mode, use a modifier-click to follow a citation.

Keep the citing note visible alongside the reader to see faint highlights for its resolved citations. Quote Leap considers up to 100 unique companion citations. A clicked passage briefly gets a stronger highlight. PDF highlights are display-only and leave the file, text selection, and search state intact.

The citation is ordinary Markdown. Its link stores a path plus a text quote selector with the passage and nearby context. This lets the reader find the passage even when layout changes. A revised edition or a changed text layer can make a link harder to resolve. [Web Annotation Data Model](https://www.w3.org/TR/annotation-model/#text-quote-selector)

### PDF details

Quote Leap uses Obsidian’s bundled PDF engine. It reconstructs ordinary one- and two-column prose, joins wrapped lines, and handles common ligatures, discretionary hyphens, and repeated running headers or footers. Passage highlights can span lines, columns, or pages. Check quotations from OCR text, unusual layouts, equations, or tables especially carefully.

A scan needs an existing searchable text layer. Run OCR on a copy before using it with Quote Leap. Password-protected PDFs are unsupported.

PDF citations also carry the physical PDF page number as a fallback. If the text cannot be located, the link opens that page. If several locations tie when following an existing PDF citation, the click shows the first in document order and reports the ambiguity. Automatic companion highlights are shown for uniquely located passages. Older page-and-selection citations remain supported. Passage highlighting depends on the native viewer’s text layer, with page navigation available as a fallback.

## Privacy and file limits

Matching and reading happen locally, with no account, telemetry, or uploads. Quote Leap reads files outside the vault when you explicitly choose them or follow an external EPUB citation. The EPUB reader disables scripts and blocks network resources. Select local source files, since network URLs and UNC paths are unsupported.

Use vault-relative sources for portable citations. A link to an external file includes its absolute path, which may reveal your username or directory names when shared. The link also contains the matched passage and nearby source text. Review links before sharing a note. The EPUB reader can reopen vault books from saved workspace state. For an external book, follow its citation again after restarting Obsidian.

- Markdown and plain-text files are limited to 10 MB.
- EPUBs are limited to 100 MB compressed, 256 MB expanded, and five million extracted characters. Archive entry and compression limits also apply. Use an unencrypted, DRM-free copy.
- PDFs are limited to 100 MB, 2,000 pages, five million extracted characters, and 500,000 text items, with up to 20,000 items per page and a one-minute extraction deadline.

## Development

Use [Bun](https://bun.sh) 1.3.14 and Node.js 22 (22.13 or later).

```bash
bun install --frozen-lockfile
bun run release:prepare
```

`bun run check` verifies third-party notices, formatting, lint, tests, types, the production build, and the dependency audit. `bun run release:prepare` also validates version metadata and copies the three install files into `dist/`. Use `bun run dev` for watch builds and a disposable vault for reader testing.

The automated PDF tests use generated fixtures. For a local extraction or matching check, run:

```bash
bun run scripts/inspect-pdf.ts /path/to/book.pdf "words to find"
```

The [release checklist](docs/release-checklist.md) has the live Obsidian smoke tests and the release procedure.

## Feedback and license

Report bugs on [GitHub Issues](https://github.com/andymatuschak/quote-leap/issues). Include your OS, Obsidian and Quote Leap versions, file format, and a small example you can share. For citation issues, include the view mode and what happened when you clicked. A made-up example or an openly licensed source is helpful.

Quote Leap is licensed under the [MIT License](LICENSE). Third-party code retains its respective licenses. See [third-party notices](THIRD_PARTY_NOTICES.txt).
