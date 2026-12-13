/// pure color helpers for mimicking a field's colors legibly

export type Rgba = { r: number; g: number; b: number; a: number };

/// parses the rgb()/rgba() strings getComputedStyle produces
export function parseColor(value: string): Rgba | null {
	const match = value.match(
		/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/,
	);
	if (match === null) return null;
	let a = 1;
	if (match[4] !== undefined) {
		a = match[4].endsWith("%")
			? parseFloat(match[4]) / 100
			: parseFloat(match[4]);
	}
	return {
		r: parseFloat(match[1]),
		g: parseFloat(match[2]),
		b: parseFloat(match[3]),
		a,
	};
}

function channel(v: number): number {
	const s = v / 255;
	return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/// WCAG relative luminance, 0 (black) to 1 (white)
export function luminance(c: Rgba): number {
	return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/// WCAG contrast ratio, 1 to 21
export function contrast(a: Rgba, b: Rgba): number {
	const la = luminance(a);
	const lb = luminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const DARK_BACK = "rgb(40, 44, 52)";
const LIGHT_TEXT = "rgb(224, 228, 239)";
const MIN_CONTRAST = 3;

/// keeps the mimicked colors when they're legible together; otherwise
/// adjusts one of them, preferring a dark theme
export function ensureContrast(
	color: string,
	backgroundColor: string,
): { color: string; backgroundColor: string } {
	const text = parseColor(color);
	const back = parseColor(backgroundColor);
	if (text === null || back === null) {
		return { color, backgroundColor };
	}
	if (contrast(text, back) >= MIN_CONTRAST) {
		return { color, backgroundColor };
	}
	const darkBack = parseColor(DARK_BACK);
	if (darkBack !== null && contrast(text, darkBack) >= MIN_CONTRAST) {
		return { color, backgroundColor: DARK_BACK };
	}
	return { color: LIGHT_TEXT, backgroundColor: DARK_BACK };
}
