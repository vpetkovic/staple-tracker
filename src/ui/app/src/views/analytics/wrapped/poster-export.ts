/**
 * TAKING THE YEAR AWAY: a poster as a PNG at twice its size, and text on the clipboard.
 *
 * The PNG is painted from the same marks the page shows (`poster.ts`). Colours come from the
 * stylesheet, resolved by the browser, so a theme that follows light and dark is saved the way it
 * looks. Nothing leaves the computer.
 */
import { FONT, SHEET, type Scene } from "./poster";
import { themeVars, type ThemeSpec } from "./themes";

const SCALE = 2;

/** What `--w-<role>` is in this theme, on this page now, as a colour a canvas takes. A generated theme brings its values along. */
export function palette(theme: ThemeSpec) {
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.setAttribute("data-wrapped-theme", theme.base);
  if (theme.roles) probe.setAttribute("data-wrapped-custom", "");
  for (const [name, value] of Object.entries(themeVars(theme))) probe.style.setProperty(name, value);
  document.body.append(probe);
  const known = new Map<string, string>();
  return {
    ink: (role: string): string => {
      let colour = known.get(role);
      if (colour === undefined) {
        probe.style.color = `var(--w-${role})`;
        colour = getComputedStyle(probe).color;
        known.set(role, colour);
      }
      return colour;
    },
    done: () => probe.remove(),
  };
}

function paintScene(paint: CanvasRenderingContext2D, scene: Scene, ink: (role: string) => string): void {
  paint.scale(SCALE, SCALE);
  paint.fillStyle = ink("bg");
  paint.fillRect(0, 0, SHEET.w, SHEET.h);
  for (const mark of scene.marks) {
    paint.save();
    if (mark.alpha !== undefined && mark.t !== "glow") paint.globalAlpha = mark.alpha;
    if ("multiply" in mark && mark.multiply) paint.globalCompositeOperation = "multiply";
    if (mark.t === "rect") {
      paint.fillStyle = ink(mark.fill);
      paint.beginPath();
      paint.roundRect(mark.x, mark.y, mark.w, mark.h, Math.min(mark.r ?? 0, mark.w / 2, mark.h / 2));
      paint.fill();
    } else if (mark.t === "line") {
      paint.strokeStyle = ink(mark.stroke);
      paint.lineWidth = mark.w;
      if (mark.dash) paint.setLineDash([...mark.dash]);
      paint.beginPath();
      paint.moveTo(mark.x1, mark.y1);
      paint.lineTo(mark.x2, mark.y2);
      paint.stroke();
    } else if (mark.t === "circle") {
      paint.fillStyle = ink(mark.fill);
      paint.beginPath();
      paint.arc(mark.cx, mark.cy, mark.r, 0, Math.PI * 2);
      paint.fill();
    } else if (mark.t === "glow") {
      // Two layers with the colour whole, faded by a mask: a computed colour need not be one that takes an alpha.
      const layer = document.createElement("canvas");
      layer.width = SHEET.w;
      layer.height = SHEET.h;
      const soft = layer.getContext("2d")!;
      const fade = soft.createRadialGradient(mark.cx, mark.cy, 0, mark.cx, mark.cy, mark.r);
      fade.addColorStop(0, `rgb(0 0 0 / ${mark.alpha})`);
      fade.addColorStop(1, "rgb(0 0 0 / 0)");
      soft.fillStyle = fade;
      soft.fillRect(0, 0, SHEET.w, SHEET.h);
      soft.globalCompositeOperation = "source-in";
      soft.fillStyle = ink(mark.fill);
      soft.fillRect(0, 0, SHEET.w, SHEET.h);
      paint.drawImage(layer, 0, 0);
    } else {
      paint.fillStyle = ink(mark.fill);
      paint.font = `${mark.weight} ${mark.size}px ${mark.mono ? FONT.mono : FONT.sans}`;
      paint.textAlign = mark.anchor === "middle" ? "center" : (mark.anchor ?? "start");
      paint.letterSpacing = `${(mark.tracking ?? 0) * mark.size}px`;
      paint.fillText(mark.text, mark.x, mark.y);
    }
    paint.restore();
  }
}

const FONT_WAIT_MS = 400;

/**
 * A weight that is not on the page yet is not in the canvas either. Nearly always they all are, and
 * then this waits for nothing: the share sheet has to open while the browser still counts the press
 * that asked for it. A font that is slow to come is not worth losing that for.
 */
export async function fontsFor(scene: Scene, fonts: Pick<FontFaceSet, "check" | "load"> | undefined = typeof document === "undefined" ? undefined : document.fonts): Promise<void> {
  if (!fonts) return;
  const wanted = [...new Set(scene.marks.flatMap((mark) => (mark.t === "text" ? [`${mark.weight} 40px ${mark.mono ? FONT.mono : FONT.sans}`] : [])))];
  const missing = wanted.filter((font) => !fonts.check(font));
  if (missing.length === 0) return;
  await Promise.race([Promise.allSettled(missing.map((font) => fonts.load(font))), new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS))]);
}

export async function posterPng(scene: Scene): Promise<Blob> {
  await fontsFor(scene);
  const canvas = document.createElement("canvas");
  canvas.width = SHEET.w * SCALE;
  canvas.height = SHEET.h * SCALE;
  const paint = canvas.getContext("2d");
  if (!paint) throw new Error("This browser cannot draw the picture.");
  const { ink, done } = palette(scene.theme);
  try {
    paintScene(paint, scene, ink);
  } finally {
    done();
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("This browser could not save the picture."))), "image/png"));
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Safari reads the address after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Copies text, also from a page that is not served over HTTPS (another device on the network). */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.cssText = "position:fixed;inset:0;opacity:0;font-size:16px";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("This browser did not allow copying.");
}
