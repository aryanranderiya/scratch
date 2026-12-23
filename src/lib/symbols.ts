import { api } from "./api";
import symbols from "./symbols.json";

export type IconName = keyof typeof symbols;

/**
 * Have macOS draw its own SF Symbols and publish each one as a CSS variable
 * that Icon uses as a mask. Nothing of Apple's artwork is bundled.
 */
export async function loadSymbols() {
	const images = await api.systemSymbols(Object.values(symbols));
	for (const [name, symbol] of Object.entries(symbols)) {
		const image = images[symbol];
		if (image) document.documentElement.style.setProperty(`--icon-${name}`, `url(${image})`);
	}
}
