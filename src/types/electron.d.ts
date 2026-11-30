declare module "electron" {
	export const remote: {
		dialog: {
			showOpenDialog(options: {
				properties: string[];
				title: string;
				filters: Array<{ name: string; extensions: string[] }>;
			}): Promise<{ canceled: boolean; filePaths: string[] }>;
		};
	};
}
