declare module "epubjs/lib/managers/views/iframe" {
	import type Section from "epubjs/types/section";
	import View, { type ViewSettings } from "epubjs/types/managers/view";

	export default class EpubIframeView extends View {
		constructor(section: Section, options: ViewSettings);
		create(): HTMLIFrameElement;
	}
}
