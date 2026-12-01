# Quote Leap

![Video of plugin in action](docs/demo.gif)

Quote Leap is an [Obsidian](https://obsidian.md) plugin that lets you quickly create linked excerpts from books or articles while you're taking notes, using a shorthand designed to be typed or [spoken and transcribed](https://github.com/andymatuschak/interactive-transcripts).

In brief: you type "quote" (or "quote paragraph") followed by 3-5 words from the passage. The plugin adds a command which finds that word sequence in a source text. It replaces your short reference string with the full sentence(s) containing it, or (for "quote paragraph") with the containing paragraph. It also adds a deep link into the source text.

## Installation

### Install with BRAT (recommended)

1. In Obsidian, go to **Settings → Community plugins → Browse**, search for [BRAT](https://community.obsidian.md/plugins/obsidian42-brat), then install and enable it.
2. In BRAT’s settings, choose **Add Beta Plugin** and enter `https://github.com/andymatuschak/quote-leap`.
3. Select **Latest version** if prompted, then click **Add Plugin**. After installation, make sure **Quote Leap** is enabled under **Settings → Community plugins**.

### Install manually

1. Open the latest [Quote Leap release](https://github.com/andymatuschak/quote-leap/releases/latest). Under **Assets**, download `main.js`, `manifest.json`, and `styles.css`.
2. In your vault folder, create `.obsidian/plugins/quote-leap/` and put all three files there.
3. Restart Obsidian. Open **Settings → Community plugins**, enable community plugins if prompted, then turn on **Quote Leap**.

If Quote Leap appears in **Settings → Community plugins → Browse**, you can also install and enable it directly from Obsidian.

## Try it

This plugin was designed to be used with reading material in PDFs and EPUBs, but you can test it out by excerpting from text in another Markdown note.

Create an Obsidian note called `Reading` and paste in this sample text:

```text
Readers often mark passages so they can return to them later. Good excerpts give you a way back to the passage and its context.
```

In a second note, add this in a new paragraph:

```text
quote give you a way
```

Click the quote button that appears alongside that text, or run **Quote Leap: Process current quote** from the command palette. Choose **Browse vault** and select `Reading.md`. You'll get the full sentence with a deep link arrow at the end:

> Good excerpts give you a way back to the passage and its context. ↗

## Mechanics

- Start a paragraph with `quote`, followed by a substring to match.
- `quote` will expand to the nearest containing sentence(s). Use `quote paragraph` to capture the whole source paragraph.
- Leave a blank line between your quote directive and any commentary you add.
- Use **Quote Leap: Process all quotes** to bulk process quotes.
- Choose **Use PDF** beside an open PDF to use it as your source.
- Choose **Browse vault** to quickly select files in the vault, or **Browse system** to select a source from your file system.

Matching considers the full text of the directive and tolerates ordinary spelling and transcription errors, including some omitted, added, split, or merged words. Best to provide at least three words. More distinctive wording helps if the phrase is common.

If there’s no credible match or several competitive matches, your directive will be marked as unresolved. Try more surrounding words or correct mistranscriptions.

## Excerpt links

For EPUBs and vault PDFs, clicking an excerpt's deep link will open a vertical split, or reuse an existing viewer if the text is already open. Use **Cmd/Ctrl-click** for a new tab. Use **Cmd+Option-click** on macOS or **Ctrl+Alt-click** on Windows and Linux for a new split. PDFs outside the vault will open in the system viewer (currently without deep linking).

Deep links are standard Markdown syntax, using [W3 Web Annotation](https://w3c.github.io/web-annotation/) syntax to specify the target.

## Development

Warning: this was primarily implemented by coding agents, with minimal technical oversight!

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

## Thanks

Thanks to [Rob Ochshorn](https://rmozone.com) for hacking on an earlier (realtime speech processing!) version of this. Thanks to Canon Cat and its LEAP key for inspiring this project's central insight: "I can uniquely point to any spot in a book with just a few consective words!"

Work on this plugin and [the talk in which it was introduced](https://andymatuschak.org/tat/) was made possible by [my Patreon community](https://patreon.com/quantumcountry).

Special thanks to my sponsor-level patrons, [Adam Marblestone](http://www.adammarblestone.org), [Adam Wiggins](https://twitter.com/hirodusk), [Andrew Sanchez](https://x.com/informandrew), [Andrew Sutherland](https://asuth.com/), Andy Schriner, [Ben Springwater](https://twitter.com/benspringwater), [Bert Muthalaly](http://somethingdoneright.net/), Boris Verbitsky, [Calvin French-Owen](http://calv.info/), [Dan Romero](https://danromero.org/), [David Wilkinson](https://david.wilkinson.xyz/about), Dylan Houlihan, [fnnch](https://fnnch.com/), Greg Vardy, [Heptabase](https://heptabase.com), [James Hill-Khurana](https://jameshk.com/), James Archer, James Lindenbaum, [Jesse Andrews](https://m4ke.org), [Kevin Lynagh](https://kevinlynagh.com/), [Kinnu](http://kinnu.xyz), [Lambda AI Hardware](https://lambdalabs.com/), [Ludwig Petersson](https://twitter.com/ludwig), [Maksim Stepanenko](http://maksim.ms/), [Matt Knox](http://mattknox.com/), [Matt Kraning](https://www.linkedin.com/in/matt-kraning/), Michael Slade, [Mickey McManus](http://www.t-1ventures.com/), [Mintter](http://mintter.com/), [Patrick Collison](https://patrickcollison.com/), [Peter Hartree](https://peterhartree.co.uk/), [Ross Boucher](http://rossboucher.com), [Russel Simmons](https://github.com/rsimmons/), [Salem Al-Mansoori](https://twitter.com/uncomposition), [Sana Labs](https://www.sanalabs.com/), [Thomas Honeyman](https://thomashoneyman.com/), Todor Markov, [Tooz Wu](https://twitter.com/toozwu), William Clausen, [William Laitinen](https://www.exigeinternational.com/), [Yaniv Tal](https://twitter.com/yanivgraph).
