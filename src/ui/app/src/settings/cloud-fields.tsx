/**
 * The pieces every connect form on the cloud page shares: the draft, the four
 * fields, and the facts list a consent screen is drawn from.
 *
 * Split out of `CloudSection.tsx` when the hub's own connection (STA-289) became the
 * fourth form to need them — the current workspace, one row, the hub-wide fan-out,
 * and now the hub registry. A module both `CloudSection.tsx` and
 * `HubRegistryPanel.tsx` import, rather than the second importing the first, so the
 * two components do not form an import cycle.
 */
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Field, InlineError } from "./form/primitives";
import { CONTROL, FieldRow, Switch } from "./page/blocks";
import type { CloudFact } from "./cloud-settings";

/** A connect form's draft. Held by the section, rendered by the panel. */
export interface ConnectDraft {
  endpoint: string;
  enrollment: string;
  label: string;
  /** `staple cloud connect --credential-file`. Chosen before the preview, because the preview states the consequence. */
  credentialFile: boolean;
}

export const EMPTY_DRAFT: ConnectDraft = { endpoint: "", enrollment: "", label: "", credentialFile: false };

/**
 * What each field says about itself. ONE copy, read by both renderings below: the
 * descriptions are part of what consent is given to, so two copies would be two places for
 * a promise to drift.
 */
const FIELD_COPY = {
  endpoint: "The https origin of the sync service. Shown back to you for confirmation before anything is sent.",
  enrollment:
    "This repository's enrollment secret for the first computer, or an existing device token from a computer that is already connected.",
  label: "Sent to the server so you can tell your computers apart. Defaults to this computer's hostname.",
  credentialFile:
    "By default the secret goes into this computer's keychain. Turn this on to put it in a 0600 file in your staple home instead, the same choice as `staple cloud connect --credential-file`. The next screen states which one it will be.",
} as const;

/**
 * A field's box stays the desk's 32px; on a touch screen this label around it grows the tap
 * to 44px (an `<input>` cannot carry a `before:` area of its own).
 */
function TapLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block w-full pointer-coarse:-my-1.5 pointer-coarse:py-1.5">
      {children}
    </label>
  );
}

/**
 * The four fields a connect needs, wherever it is being offered.
 *
 * Factored out when the workspace list grew its own per-row connect — S17
 * (STA-278). Not for brevity: the fields' DESCRIPTIONS are part of what consent
 * is given to. "The next screen states which one it will be", said about the
 * credential store, is a promise, and a second copy of these fields would be a
 * second place for that promise to be worded slightly differently and to drift
 * out of step with what the preview actually says.
 *
 * `idPrefix` keeps the label/input association unique when two of these are on
 * the page — the current workspace's form and one row's — which is a real state
 * and not a hypothetical.
 */
export function ConnectFields({
  idPrefix,
  draft,
  problem,
  onDraft,
  enrollmentDescription,
}: {
  idPrefix: string;
  draft: ConnectDraft;
  problem: string | null;
  onDraft: (patch: Partial<ConnectDraft>) => void;
  /** What the secret is, where that differs from a workspace's. */
  enrollmentDescription?: string;
}) {
  return (
    <>
      <Field
        id={`${idPrefix}-endpoint`}
        label="Service endpoint"
        description={FIELD_COPY.endpoint}
      >
        {(aria) => (
          <TapLabel htmlFor={aria.id}>
            <Input
              {...aria}
              className={CONTROL}
              value={draft.endpoint}
              placeholder="https://…"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onDraft({ endpoint: event.target.value })}
            />
          </TapLabel>
        )}
      </Field>
      <Field
        id={`${idPrefix}-enrollment`}
        label="Enrollment credential"
        description={enrollmentDescription ?? FIELD_COPY.enrollment}
      >
        {(aria) => (
          <TapLabel htmlFor={aria.id}>
            <Input
              {...aria}
              className={CONTROL}
              type="password"
              value={draft.enrollment}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onDraft({ enrollment: event.target.value })}
            />
          </TapLabel>
        )}
      </Field>
      <Field
        id={`${idPrefix}-label`}
        label="Device label"
        description={FIELD_COPY.label}
      >
        {(aria) => (
          <TapLabel htmlFor={aria.id}>
            <Input
              {...aria}
              className={CONTROL}
              value={draft.label}
              placeholder="this computer's hostname"
              onChange={(event) => onDraft({ label: event.target.value })}
            />
          </TapLabel>
        )}
      </Field>
      <Field
        id={`${idPrefix}-credential-file`}
        label="Store the credential in a file"
        description={FIELD_COPY.credentialFile}
      >
        {(aria) => (
          <label className="flex h-8 items-center gap-2 text-[13px] pointer-coarse:-my-1.5 pointer-coarse:py-1.5">
            <input
              {...aria}
              type="checkbox"
              role="switch"
              aria-checked={draft.credentialFile}
              checked={draft.credentialFile}
              onChange={(event) => onDraft({ credentialFile: event.target.checked })}
              className="accent-primary size-4"
            />
            <span>{draft.credentialFile ? "A 0600 file" : "This computer's keychain"}</span>
          </label>
        )}
      </Field>
      {problem ? <InlineError>{problem}</InlineError> : null}
    </>
  );
}

/**
 * The same four fields as rows of a settings page (`FieldRow`), for the sync pages. Render
 * inside a `Rows` (or any `<ul>`): each field is one `<li>`. What is missing is not drawn
 * here: it is the reason the form's Review button is off, said beside that button.
 *
 * A field is drawn at the desk's height everywhere; on a touch screen the wrapping `<label>`
 * grows the tap to 44px without growing the box (an `<input>` cannot carry a `before:` area).
 */
export function ConnectFieldRows({
  idPrefix,
  draft,
  onDraft,
}: {
  idPrefix: string;
  draft: ConnectDraft;
  onDraft: (patch: Partial<ConnectDraft>) => void;
}) {
  const input = (key: "endpoint" | "enrollment" | "label", props: { type?: string; placeholder?: string; spellCheck?: boolean }) => (
    <TapLabel htmlFor={`${idPrefix}-${key}`}>
      <Input
        id={`${idPrefix}-${key}`}
        className={cn(CONTROL, "w-full")}
        value={draft[key]}
        autoComplete="off"
        {...props}
        onChange={(event) => onDraft({ [key]: event.target.value })}
      />
    </TapLabel>
  );
  return (
    <>
      <FieldRow
        label="Service address"
        htmlFor={`${idPrefix}-endpoint`}
        description={FIELD_COPY.endpoint}
        control={input("endpoint", { placeholder: "https://…", spellCheck: false })}
      />
      <FieldRow
        label="Enrollment credential"
        htmlFor={`${idPrefix}-enrollment`}
        description={FIELD_COPY.enrollment}
        control={input("enrollment", { type: "password", spellCheck: false })}
      />
      <FieldRow
        label="Device label"
        htmlFor={`${idPrefix}-label`}
        description={FIELD_COPY.label}
        control={input("label", { placeholder: "this computer's hostname" })}
      />
      <FieldRow
        label="Store the credential in a file"
        htmlFor={`${idPrefix}-credential-file`}
        description={FIELD_COPY.credentialFile}
        control={
          <span className="flex items-center gap-2.5">
            <span className="text-label text-text-secondary">{draft.credentialFile ? "A 0600 file" : "This computer's keychain"}</span>
            <Switch
              id={`${idPrefix}-credential-file`}
              checked={draft.credentialFile}
              onCheckedChange={(next) => onDraft({ credentialFile: next })}
            />
          </span>
        }
      />
    </>
  );
}

/** One label/value pair, the shape `connectionFacts` and friends produce. */
export function Facts({ facts }: { facts: readonly CloudFact[] }): ReactNode {
  if (facts.length === 0) return null;
  return (
    <dl data-cloud-facts className="grid gap-x-4 gap-y-1 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
      {facts.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-[12px] text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 text-[12px] wrap-anywhere">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}
