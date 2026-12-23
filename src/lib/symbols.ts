import { api } from "./api";
import symbols from "./symbols.json";

export type IconName = keyof typeof symbols;

/**
 * Have macOS draw its own SF Symbols and add a style rule for each, which Icon
 * picks by name. Nothing of Apple's artwork is bundled.
 */
export async function loadSymbols() {
	const images = await api.systemSymbols(Object.values(symbols));
	const rules = await Promise.all(
		Object.entries(symbols).map(async ([name, symbol]) => {
			const image = images[symbol];
			if (!image) return "";
			// A blob URL is decoded once; a data URL in the rule is parsed on every restyle.
			const url = URL.createObjectURL(await (await fetch(image)).blob());
			return `.icon[data-icon="${name}"] { mask-image: url(${url}); }`;
		}),
	);
	const style = document.createElement("style");
	style.textContent = rules.join("\n");
	document.head.append(style);
}
