/**
 * Colour sums for the generated themes: OKLCH in, a `#rrggbb` out, and how readable one is on
 * another (WCAG 2 contrast). OKLCH because its lightness is the one the eye sees: every hue at one
 * lightness makes one family. Pure.
 */

export interface Oklch {
  /** Lightness, 0 to 1. */
  readonly l: number;
  readonly c: number;
  /** Hue in degrees. */
  readonly h: number;
}

function linear({ l, c, h }: Oklch): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
}
const inGamut = (rgb: readonly number[]): boolean => rgb.every((value) => value >= -0.0005 && value <= 1.0005);

/** The colour as hex. One the screen cannot show loses chroma until it can, and keeps its hue and lightness. */
export function hex(colour: Oklch): string {
  let { c } = colour;
  let rgb = linear(colour);
  while (!inGamut(rgb) && c > 0) {
    c = Math.max(0, c - 0.004);
    rgb = linear({ ...colour, c });
  }
  const byte = (value: number): string => {
    const clamped = Math.min(1, Math.max(0, value));
    const gamma = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(gamma * 255).toString(16).padStart(2, "0");
  };
  return `#${rgb.map(byte).join("")}`;
}

function luminance(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast of two hex colours, 1 to 21. */
export function contrast(one: string, other: string): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** The colour as given, or moved in lightness, away from the grounds, until it reads at `ratio` on every one of them. */
export function readable(colour: Oklch, grounds: readonly string[], ratio: number): string {
  const up = luminance(grounds[0]!) < 0.18;
  let { l } = colour;
  let out = hex(colour);
  while (grounds.some((ground) => contrast(out, ground) < ratio) && l > 0 && l < 1) {
    l = Math.min(1, Math.max(0, l + (up ? 0.01 : -0.01)));
    out = hex({ ...colour, l });
  }
  return out;
}
