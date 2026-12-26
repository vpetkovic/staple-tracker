/** A poster on the page: `poster.ts`'s marks as SVG, coloured by the theme it sits in. */
import { memo } from "react";
import { cn } from "@/lib/utils";
import { wear } from "./themes";
import { FONT, SHEET, type Mark, type Scene } from "./poster";

const ink = (name: string): string => `var(--w-${name})`;
const blend = (mark: { multiply?: boolean }) => (mark.multiply ? ({ mixBlendMode: "multiply" } as const) : {});

function Shape({ mark, id }: { mark: Mark; id: string }) {
  switch (mark.t) {
    case "rect": return <rect x={mark.x} y={mark.y} width={mark.w} height={mark.h} rx={Math.min(mark.r ?? 0, mark.w / 2, mark.h / 2)} opacity={mark.alpha} style={{ fill: ink(mark.fill), ...blend(mark) }} />;
    case "line": return <line x1={mark.x1} y1={mark.y1} x2={mark.x2} y2={mark.y2} strokeWidth={mark.w} strokeDasharray={mark.dash?.join(" ")} opacity={mark.alpha} style={{ stroke: ink(mark.stroke) }} />;
    case "circle": return <circle cx={mark.cx} cy={mark.cy} r={mark.r} opacity={mark.alpha} style={{ fill: ink(mark.fill), ...blend(mark) }} />;
    case "glow":
      return (
        <>
          <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={mark.cx} cy={mark.cy} r={mark.r}>
            <stop offset="0" stopOpacity={mark.alpha} style={{ stopColor: ink(mark.fill) }} />
            <stop offset="1" stopOpacity="0" style={{ stopColor: ink(mark.fill) }} />
          </radialGradient>
          <circle cx={mark.cx} cy={mark.cy} r={mark.r} fill={`url(#${id})`} />
        </>
      );
    case "text":
      return (
        <text x={mark.x} y={mark.y} fontSize={mark.size} fontWeight={mark.weight} textAnchor={mark.anchor} opacity={mark.alpha} style={{ fill: ink(mark.fill), fontFamily: mark.mono ? FONT.mono : FONT.sans, letterSpacing: `${(mark.tracking ?? 0) * mark.size}px`, ...blend(mark) }}>
          {mark.text}
        </text>
      );
  }
}

/** `id` tells one poster's gradient from another's on the same page. */
export const PosterSvg = memo(function PosterSvg({ scene, id, className, decorative = false }: { scene: Scene; id: string; className?: string; decorative?: boolean }) {
  return (
    <svg viewBox={`0 0 ${SHEET.w} ${SHEET.h}`} {...wear(scene.theme)} data-poster={id} className={cn("w-poster", className)} {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": scene.title })}>
      <rect width={SHEET.w} height={SHEET.h} style={{ fill: ink("bg") }} />
      {scene.marks.map((mark, index) => <Shape key={index} mark={mark} id={`w-glow-${id}-${index}`} />)}
    </svg>
  );
});
