/** One chapter: its figure, its sentence, its facts and its picture. The Story and the Wall set it at different sizes. */
import { Monitor } from "lucide-react";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { THIS_COMPUTER, type Chapter } from "./chapters";
import { signalTone } from "./poster";
import { VisualView } from "./visuals";

const COUNT_MS = 700;

/** How long a figure is, in figures: a percent sign is half as wide again as a digit, a comma or a space about half one. */
export const measure = (text: string): number => [...text].reduce((length, char) => length + (/[%→×mwMW]/.test(char) ? 1.5 : /[,. ilj]/.test(char) ? 0.5 : 1), 0);

/** A whole number counts up to itself once. Anything else, and anyone who asked for less motion, gets it at once. */
function Figure({ text, count }: { text: string; count: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = Number(text.replaceAll(",", ""));
    const node = ref.current;
    if (!count || !node || !Number.isInteger(target) || target < 20 || (target > 1999 && target < 2100) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const began = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, now - began) / COUNT_MS);
      node.textContent = part === 1 ? text : Math.round(target * (0.6 + 0.4 * (1 - (1 - part) ** 4))).toLocaleString("en-US");
      if (part < 1) frame = requestAnimationFrame(step);
    };
    step(began);
    return () => {
      cancelAnimationFrame(frame);
      node.textContent = text;
    };
  }, [text, count]);
  return <span ref={ref} aria-hidden>{text}</span>;
}

export function ChapterFace({ chapter, index, count = false, compact = false, heading: Heading = "h2" }: { chapter: Chapter; index: number; count?: boolean; compact?: boolean; heading?: "h2" | "h3" }) {
  return (
    <div className="w-face" data-tone={signalTone(index)} data-chapter={chapter.id} style={{ "--w-chars": Math.max(3, measure(chapter.hero)) } as CSSProperties}>
      <div className="w-lead">
        <Heading className="w-kicker">
          <span>{chapter.kicker}</span>
          {chapter.local ? <span className="w-badge"><Monitor aria-hidden className="mr-1 inline size-3 align-[-1.5px]" />{THIS_COMPUTER}</span> : null}
        </Heading>
        <p className="w-hero">
          <span className="sr-only">{chapter.hero}</span>
          <Figure key={chapter.hero} text={chapter.hero} count={count} />
        </p>
        {chapter.unit ? <p className="w-unit">{chapter.unit}</p> : null}
        <p className="w-headline">{chapter.headline}</p>
        {chapter.facts.length > 0 ? (
          <dl className="w-facts">
            {chapter.facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {chapter.note ? <p className="w-note">{chapter.note}</p> : null}
      </div>
      <div className="w-figure">
        <VisualView visual={chapter.visual} label={chapter.kicker} compact={compact} />
      </div>
    </div>
  );
}
