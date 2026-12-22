/**
 * The shared detail primitives: the relative date formatter (pure, clock and zone injected)
 * and the markup contract of the small components both detail lanes build on.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DetailCard,
  DetailEmptyState,
  DetailNotice,
  DetailQuote,
  DetailRow,
  DetailRows,
  FACT_CARET_CLASS,
  FACT_CLASS,
  FactItem,
  FactSeparator,
  FactText,
  FactsLine,
  Notice,
  PersonChip,
  Quote,
  RelativeTime,
  Row,
  SectionHeading,
  Stat,
  StatGroup,
  actorLabel,
  formatDuration,
  formatExact,
  formatRelative,
  formatStamp,
} from "./index";

const NOW = new Date("2026-09-27T15:00:00Z");
const at = (iso: string) => formatRelative(iso, { now: NOW, timeZone: "UTC" });

describe("formatRelative", () => {
  it("says the last minute as just now", () => {
    expect(at("2026-09-27T14:59:40Z")).toBe("Just now");
  });

  it("counts minutes, then hours, within the same day", () => {
    expect(at("2026-09-27T14:48:00Z")).toBe("12 min ago");
    expect(at("2026-09-27T14:00:30Z")).toBe("59 min ago");
    expect(at("2026-09-27T11:00:00Z")).toBe("4 hr ago");
    expect(at("2026-09-27T00:10:00Z")).toBe("14 hr ago");
  });

  it("uses calendar words past midnight, not a 24-hour window", () => {
    expect(at("2026-09-26T23:30:00Z")).toBe("Yesterday");
    expect(at("2026-09-26T01:00:00Z")).toBe("Yesterday");
    expect(at("2026-09-24T10:00:00Z")).toBe("Thursday");
  });

  it("drops to a short date after a week, with the year only when it is not this year", () => {
    expect(at("2026-09-12T10:00:00Z")).toBe("Sep 12");
    expect(at("2025-10-09T10:00:00Z")).toBe("Oct 9, 2025");
  });

  it("reads calendar days in the zone it is given", () => {
    // 01:00 UTC on the 27th is still the 26th in New York.
    expect(formatRelative("2026-09-27T01:00:00Z", { now: NOW, timeZone: "America/New_York" })).toBe("Yesterday");
    expect(formatRelative("2026-09-27T01:00:00Z", { now: NOW, timeZone: "UTC" })).toBe("14 hr ago");
  });

  it("reads anything under 5 minutes in the future as clock skew: just now", () => {
    expect(at("2026-09-27T15:01:30Z")).toBe("Just now");
    expect(at("2026-09-27T15:02:00Z")).toBe("Just now");
    expect(at("2026-09-27T15:04:59Z")).toBe("Just now");
    expect(at("2026-09-27T15:05:00Z")).toBe("in 5 min");
  });

  it("speaks forwards for a future date", () => {
    expect(at("2026-09-27T15:05:00Z")).toBe("in 5 min");
    expect(at("2026-09-28T09:00:00Z")).toBe("Tomorrow");
  });

  it("drops the capital mid-sentence, but never from a weekday or a month", () => {
    const mid = (iso: string) => formatRelative(iso, { now: NOW, timeZone: "UTC", inSentence: true });
    expect(mid("2026-09-27T14:59:40Z")).toBe("just now");
    expect(mid("2026-09-26T23:30:00Z")).toBe("yesterday");
    expect(mid("2026-09-24T10:00:00Z")).toBe("Thursday");
    expect(mid("2026-09-12T10:00:00Z")).toBe("Sep 12");
  });

  it("returns null for a missing or unreadable value, never 'Invalid Date'", () => {
    expect(at("")).toBeNull();
    expect(formatRelative(null)).toBeNull();
    expect(formatRelative(undefined)).toBeNull();
    expect(at("not a date")).toBeNull();
  });
});

describe("formatExact and formatDuration", () => {
  it("gives the full local time for the tooltip", () => {
    expect(formatExact("2026-09-27T11:18:00Z", { timeZone: "UTC" })).toBe("Sun, Sep 27, 2026, 11:18 AM UTC");
    expect(formatStamp("2026-09-02T04:14:00Z", { timeZone: "America/New_York" })).toBe("Sep 2, 2026, 12:14 AM EDT");
    expect(formatExact("nope")).toBeNull();
  });

  it("says a duration in words", () => {
    expect(formatDuration(20)).toBe("less than a minute");
    expect(formatDuration(8 * 60 + 5)).toBe("8 min");
    expect(formatDuration(3 * 3600)).toBe("3 hr");
    expect(formatDuration(86400)).toBe("1 day");
    expect(formatDuration(3 * 86400)).toBe("3 days");
    expect(formatDuration(Number.NaN)).toBe("less than a minute");
  });
});

describe("RelativeTime", () => {
  it("renders a <time> with the machine value and the exact time in its title", () => {
    const html = renderToStaticMarkup(<RelativeTime iso="2026-09-27T14:48:00Z" now={NOW} timeZone="UTC" />);
    expect(html).toContain('<time dateTime="2026-09-27T14:48:00Z"');
    expect(html).toContain('title="Sun, Sep 27, 2026, 2:48 PM UTC"');
    expect(html).toContain(">12 min ago</time>");
  });

  it("renders the fallback when there is no date", () => {
    expect(renderToStaticMarkup(<RelativeTime iso={null} fallback="Not yet" />)).toBe("Not yet");
  });
});

describe("PersonChip", () => {
  it("shows the name in the normal font beside an initial disc", () => {
    const html = renderToStaticMarkup(<PersonChip name="dux-shell" kind="agent" />);
    expect(html).toContain(">dux-shell<");
    expect(html).toContain('data-initials="DS"');
    expect(html).not.toContain("font-mono");
    expect(html).not.toContain("@dux-shell");
  });

  it("draws an agent as a rounded square and a person as a circle", () => {
    expect(renderToStaticMarkup(<PersonChip name="dux-shell" kind="agent" />)).toContain('data-person-disc="agent"');
    const human = renderToStaticMarkup(<PersonChip name="Ada Lovelace" />);
    expect(human).toContain('data-person-disc="human"');
    expect(human).toContain("rounded-full");
  });
});

describe("PersonChip — names said once, and never 'ui'", () => {
  it("keeps the initials out of the text, so a copied line reads the name alone", () => {
    const html = renderToStaticMarkup(<PersonChip name="claude" kind="agent" />);
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toBe("claude");
    expect(html).toContain('data-initials="CL"');
    expect(html).toMatch(/data-person-disc="agent"[^>]*aria-hidden="true"|aria-hidden="true"[^>]*data-person-disc="agent"/);
  });

  it("drops the disc when the name is its own initials", () => {
    const html = renderToStaticMarkup(<PersonChip name="VP" />);
    expect(html).not.toContain("data-person-disc");
    expect((html.match(/>VP</g) ?? []).length).toBe(1);
    expect(html).not.toContain("data-initials");
  });

  it("shows the web app's default actor as a place, not a person", () => {
    const html = renderToStaticMarkup(<PersonChip name="ui" kind="agent" />);
    expect(html).toContain(">Someone in the web app<");
    expect(html).not.toContain(">UI<");
    expect(html).not.toContain(">ui<");
    expect(actorLabel("")).toBe("Someone in the web app");
    expect(actorLabel("VP")).toBe("VP");
  });
});

describe("SectionHeading and DetailCard", () => {
  it("heads a section in sentence case, never uppercase, at 13px semibold in the text colour", () => {
    const html = renderToStaticMarkup(<SectionHeading>Acceptance criteria</SectionHeading>);
    const heading = /<h3[^>]*>Acceptance criteria<\/h3>/.exec(html)?.[0] ?? "";
    expect(heading).not.toBe("");
    expect(heading).toContain("text-body");
    expect(heading).toContain("font-semibold");
    expect(heading).toContain("text-foreground");
    expect(heading).not.toContain("text-text-secondary");
    expect(html).not.toContain("uppercase");
  });

  it("puts the count after the words and the action at the right of the same line", () => {
    const html = renderToStaticMarkup(
      <SectionHeading count={3} action={<button type="button">Show all</button>}>
        Done when
      </SectionHeading>,
    );
    expect(html.indexOf(">Done when</h3>")).toBeLessThan(html.indexOf('data-section-count=""'));
    expect(html).toMatch(/data-section-count=""[^>]*>3</);
    expect(html.indexOf('data-section-count=""')).toBeLessThan(html.indexOf(">Show all<"));
    expect(html).toMatch(/class="ml-auto[^"]*"><button[^>]*>Show all</);
  });

  it("draws no count for a heading without one, and keeps the semantic level it is asked for", () => {
    expect(renderToStaticMarkup(<SectionHeading count={null}>Code</SectionHeading>)).not.toContain("data-section-count");
    expect(renderToStaticMarkup(<SectionHeading as="h4">Code</SectionHeading>)).toContain(">Code</h4>");
  });

  it("draws a card as a surface with a hairline and a 12px radius, no shadow", () => {
    const html = renderToStaticMarkup(<DetailCard>body</DetailCard>);
    expect(html).toContain("rounded-xl");
    expect(html).toContain("border");
    expect(html).not.toContain("shadow");
  });
});

describe("DetailRow — one row for tasks, links, relations and files", () => {
  it("is a list item with no box: a hover fill on the link or button, no border, no card", () => {
    const html = renderToStaticMarkup(
      <DetailRows>
        <DetailRow href="#t" lead={<i data-lead="" />} title="Verdict log schema" meta="In Review" reference="STA-796" data-row="a" />
        <DetailRow onClick={() => {}} title="Second" />
        <DetailRow title="Static" />
      </DetailRows>,
    );
    expect(html).toMatch(/^<ul data-detail-rows=""/);
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).toMatch(/<li[^>]*data-row="a"><a href="#t"[^>]*hover:bg-surface-hover/);
    expect(html).toMatch(/<button type="button"[^>]*>[\s\S]*?Second/);
    expect(html).not.toMatch(/\bborder\b/);
    expect(html).not.toContain("rounded-xl");
    // The reference never truncates; the title does.
    expect(html).toMatch(/whitespace-nowrap text-text-tertiary tabular-nums">STA-796</);
    expect(html).toMatch(/truncate text-body text-foreground">Verdict log schema</);
  });

  it("grows to two lines with a sub line, and steps a finished title back", () => {
    const html = renderToStaticMarkup(<Row title="Phase 2" sub="#422 · 14 files" done />);
    expect(html).toContain("min-h-11");
    expect(html).toContain(">#422 · 14 files<");
    expect(html).toMatch(/text-text-secondary">Phase 2</);
  });

  it("opens an external link in a new tab, safely", () => {
    const html = renderToStaticMarkup(<DetailRow href="https://example.com" external title="PR" />);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
  });
});

describe("FactsLine and FactItem — the header's facts", () => {
  it("names the group, and gives each fact a name that says the property, the value and the verb", () => {
    const html = renderToStaticMarkup(
      <FactsLine>
        <FactItem property="Priority" value="Medium" verb="Change priority">
          Medium
        </FactItem>
        <FactSeparator />
        <FactText property="Assignee">Unassigned</FactText>
      </FactsLine>,
    );
    expect(html).toMatch(/^<div role="group" aria-label="Facts" data-detail-facts=""/);
    expect(html).toContain('aria-label="Priority: Medium. Change priority"');
    expect(html).toContain('data-fact="priority"');
    expect(html).toMatch(/data-fact-separator=""[^>]*aria-hidden="true"|aria-hidden="true"[^>]*data-fact-separator=""/);
    expect(html).toContain('<span class="sr-only">Assignee: </span>Unassigned');
  });

  it("is drawn at 28px with no border, reaching 44px under a finger through an invisible area", () => {
    expect(FACT_CLASS).toContain("h-7");
    expect(FACT_CLASS).toContain("px-2");
    expect(FACT_CLASS).toContain("border-0");
    expect(FACT_CLASS).toContain("hover:bg-surface-hover");
    expect(FACT_CLASS).toContain("pointer-coarse:min-h-0");
    expect(FACT_CLASS).toContain("pointer-coarse:before:-inset-y-2");
    expect(FACT_CLASS).not.toMatch(/\bh-11\b|min-h-11/);
    // A select trigger's own chevron is its caret, shown on hover and focus only; a fact's icons are never hidden.
    expect(FACT_CLASS).not.toContain("svg:last-child");
    expect(FACT_CARET_CLASS).toContain("[&>svg:last-child]:opacity-0");
    expect(FACT_CARET_CLASS).toContain("hover:[&>svg:last-child]:opacity-60");
  });

  it("draws a caret only for a fact that opens a menu, hidden until hover or focus", () => {
    const plain = renderToStaticMarkup(<FactItem property="Time" value="2h">2h</FactItem>);
    expect(plain).not.toContain("data-fact-caret");
    const menu = renderToStaticMarkup(<FactItem property="Milestone" value="October" caret>October</FactItem>);
    const caret = /<svg[^>]*data-fact-caret=""[^>]*>/.exec(menu)?.[0] ?? "";
    expect(caret).toContain("opacity-0");
    expect(caret).toContain("group-hover/fact:opacity-60");
    expect(caret).toContain('aria-hidden="true"');
  });

  it("drops the hairline on a phone, where the line wraps", () => {
    expect(renderToStaticMarkup(<FactSeparator />)).toContain("max-md:hidden");
  });
});

describe("DetailNotice — one shape in five tones", () => {
  it("is a live region with an icon, one sentence, an optional second line and actions at the right", () => {
    const html = renderToStaticMarkup(
      <DetailNotice tone="blocked" icon={<svg />} title="Waiting on STA-796" detail="It is in review." actions={<button type="button">Open</button>} />,
    );
    expect(html).toMatch(/^<div role="status" data-detail-notice="blocked"/);
    expect(html).toContain("rounded-[10px]");
    expect(html).toContain("px-3");
    expect(html).toContain('data-notice-icon=""');
    expect(html).toContain(">Waiting on STA-796</p>");
    expect(html).toContain(">It is in review.</p>");
    expect(html.indexOf(">It is in review.")).toBeLessThan(html.indexOf(">Open</button>"));
  });

  it("colours each tone from the status and plain tokens only", () => {
    const tones = { review: "--status-task-in_review", blocked: "--status-task-blocked", live: "--status-task-in_progress", ok: "--plain-ok-bg", neutral: "bg-surface-sunken" } as const;
    for (const [tone, token] of Object.entries(tones)) {
      const html = renderToStaticMarkup(<Notice tone={tone as keyof typeof tones} title="x" />);
      expect(html, tone).toContain(`data-detail-notice="${tone}"`);
      expect(html, tone).toContain(token);
      expect(html, tone).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    }
  });

  it("can be an alert, for a refusal", () => {
    expect(renderToStaticMarkup(<DetailNotice role="alert" title="Refused" />)).toMatch(/^<div role="alert"/);
  });
});

describe("DetailQuote, StatGroup and DetailEmptyState", () => {
  it("quotes behind a left rule, never in a box", () => {
    const html = renderToStaticMarkup(<DetailQuote by="Worklog · yesterday">Next: integration.</DetailQuote>);
    expect(html).toMatch(/^<blockquote data-detail-quote=""[^>]*border-l-2/);
    expect(html).not.toContain("rounded");
    expect(html).toContain(">Worklog · yesterday</div>");
    expect(renderToStaticMarkup(<Quote>x</Quote>)).toContain("data-detail-quote");
  });

  it("frames a group of figures once, with hairlines between them", () => {
    const html = renderToStaticMarkup(
      <StatGroup label="Forecast">
        <Stat label="Work left" value="6h" note="from 3 tasks" />
        <Stat label="Likely total" value="14h" />
        <Stat label="How sure" value="Fairly" />
      </StatGroup>,
    );
    expect(html).toContain('role="group" aria-label="Forecast"');
    expect(html.match(/data-stat=""/g)).toHaveLength(3);
    expect(html).toContain("rounded-xl border");
    expect(html).toContain("[&amp;&gt;*+*]:border-t");
    expect(html).toContain(">6h</div>");
  });

  it("says nothing here as one quiet line, or as a block with a command", () => {
    const inline = renderToStaticMarkup(<DetailEmptyState action={<button type="button">Link</button>}>No pull requests yet.</DetailEmptyState>);
    expect(inline).toMatch(/^<div data-detail-empty="inline"[^>]*text-text-tertiary/);
    expect(inline).toContain(">Link</button>");
    const block = renderToStaticMarkup(
      <DetailEmptyState form="block" icon={<svg />} title="No documents" command="staple doc put STA-1 plan">
        Documents an agent writes land here.
      </DetailEmptyState>,
    );
    expect(block).toContain('data-detail-empty="block"');
    expect(block).toContain(">No documents</h3>");
    expect(block).toMatch(/<code[^>]*font-mono[^>]*>staple doc put STA-1 plan<\/code>/);
  });
});
