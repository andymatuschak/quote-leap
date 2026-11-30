import type EpubIframeViewType from "epubjs/lib/managers/views/iframe";
import { secureEpubIframe } from "../utils/epubContentSecurity";

// Match epub.js's public lib entrypoint. Its Babel CommonJS export needs explicit
// .default access: Bun's native imports and production bundles unwrap it differently.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Preserve the package's CommonJS export shape in the Obsidian bundle.
const { default: EpubIframeView } = require("epubjs/lib/managers/views/iframe") as {
	default: typeof EpubIframeViewType;
};

/** epub.js iframe view with a CSP installed before srcdoc is assigned. */
export class SecureEpubIframeView extends EpubIframeView {
	create(): HTMLIFrameElement {
		const iframe = super.create();
		secureEpubIframe(iframe);
		return iframe;
	}
}
