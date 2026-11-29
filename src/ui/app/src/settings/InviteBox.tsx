/**
 * "Invite someone" in Settings → Members: a link a teammate opens to join this workspace, and
 * three ways to copy it. Drawn as the first row of the Members list while it is open.
 *
 * Generating the link is local: this computer builds it from its own connection and member
 * list, and contacts no service. The link carries no secret; a member still approves the code
 * the teammate's device shows. Any member may invite. Only the owner can admit a new person,
 * and the approval card says so when it matters.
 *
 * ## Copying over plain http
 *
 * The page is often opened over the tailnet at `http://…`, where browsers withhold
 * `navigator.clipboard`. Then the button falls back to showing the text in a read-only field,
 * selected, so a person copies it with one keystroke instead of finding that nothing happened.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Copy, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createShareOffer } from "@/lib/api";
import type { CloudShareOffer } from "@/lib/types";
import { cn } from "@/lib/utils";
import { InlineError } from "./form/primitives";
import { CONTROL, ICON_BUTTON, Row, TAP } from "./page/blocks";

export type CopyTarget = "link" | "command" | "message";

/** What the clipboard API offers, when it does. Injected in tests. */
export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

/**
 * Copy `text`, or say it could not: "copied" when the clipboard took it, "fallback" when the
 * page must show it selected instead (no clipboard API, not a secure context, or refused).
 */
export async function copyText(text: string, clipboard: ClipboardLike | null | undefined, secure = true): Promise<"copied" | "fallback"> {
  if (!clipboard || !secure) return "fallback";
  try {
    await clipboard.writeText(text);
    return "copied";
  } catch {
    return "fallback";
  }
}

export const AUTO_SYNC_NOTE =
  "Once someone joins, every device in this workspace syncs automatically, yours included. That is what keeps " +
  "a shared workspace the same on every machine.";

export interface InviteState {
  name: string;
  offer: CloudShareOffer | null;
  busy: boolean;
  error: string | null;
  /** The target whose button last copied, for its "Copied" state. */
  copied: CopyTarget | null;
  /** The target that could not be copied, shown selected in a field instead. */
  fallback: CopyTarget | null;
}

export const IDLE_INVITE: InviteState = { name: "", offer: null, busy: false, error: null, copied: null, fallback: null };

export interface InviteActions {
  onName: (name: string) => void;
  onGenerate: () => void;
  onCopy: (target: CopyTarget) => void;
}

const COPY_LABEL: Record<CopyTarget, string> = { link: "Copy link", command: "Copy command", message: "Copy message" };

export function textFor(offer: CloudShareOffer, target: CopyTarget): string {
  return target === "link" ? offer.link : target === "command" ? offer.command : offer.message;
}

function FallbackField({ value, multiline }: { value: string; multiline: boolean }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [value]);
  const shared = {
    ref,
    readOnly: true,
    value,
    "data-copy-fallback": "",
    "aria-label": "Copy this text",
    onFocus: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => event.currentTarget.select(),
  };
  return (
    <div className="space-y-1">
      {multiline ? (
        <textarea {...shared} rows={6} className="w-full rounded-md border bg-surface-sunken p-2 font-mono text-label" />
      ) : (
        <Input {...shared} className={cn(CONTROL, "font-mono text-label")} />
      )}
      <p className="text-label text-text-tertiary">This page cannot reach the clipboard here, so the text is selected: press ⌘C or Ctrl+C.</p>
    </div>
  );
}

/**
 * The invite, as a row of the Members list: what joining means as its secondary line, the
 * name field and Generate under it, then the link and its copy buttons. `onClose` folds it
 * away again (the Members group's Invite opens it).
 */
/** A label that wraps its field and grows the tap like `TAP`, the field drawn above that area. */
const FIELD_TAP = cn(TAP, "pointer-coarse:before:-inset-y-2 block [&>input]:relative [&>input]:z-[1]");
/** A button: the desk's size at every width, its tap grown to 44px or more on touch. */
const BUTTON = cn(CONTROL, TAP, "pointer-coarse:before:-inset-y-2");

export function InviteBoxView({
  state,
  actions,
  slug,
  onClose,
}: {
  state: InviteState;
  actions: InviteActions;
  slug: string;
  onClose?: () => void;
}) {
  const { offer } = state;
  return (
    <Row
      data-invite-box=""
      icon={<UserPlus />}
      title="Invite someone"
      secondary={<span data-invite-auto-note>{AUTO_SYNC_NOTE}</span>}
      trailing={
        onClose ? (
          <button type="button" aria-label="Close the invite" title="Close" onClick={onClose} className={ICON_BUTTON}>
            <X aria-hidden className="size-4" />
          </button>
        ) : null
      }
      below={
        <div className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              actions.onGenerate();
            }}
          >
            <label className="grid min-w-0 flex-1 basis-48 gap-1 text-label text-text-tertiary">
              Their name (optional)
              <Input
                data-invite-name
                value={state.name}
                placeholder="e.g. marko"
                maxLength={64}
                onChange={(event) => actions.onName(event.target.value)}
                className={cn(CONTROL, "text-foreground")}
              />
            </label>
            <Button type="submit" size="sm" className={BUTTON} disabled={state.busy} data-invite-generate>
              {state.busy ? "Generating…" : offer ? "Generate again" : "Generate link"}
            </Button>
          </form>
          {state.error ? <InlineError>{state.error}</InlineError> : null}

          {offer ? (
            <div data-invite-offer className="space-y-3">
              <label className={FIELD_TAP}>
                <Input
                  readOnly
                  value={offer.link}
                  aria-label="Invite link"
                  data-invite-link
                  className={cn(CONTROL, "font-mono text-label")}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <div className="flex flex-wrap gap-x-2 gap-y-3">
                {(["link", "command", "message"] as const).map((target) => (
                  <Button
                    key={target}
                    type="button"
                    size="sm"
                    variant={target === "link" ? "default" : "outline"}
                    className={BUTTON}
                    onClick={() => actions.onCopy(target)}
                    data-copy={target}
                    data-copied={state.copied === target ? "" : undefined}
                  >
                    {state.copied === target ? <Check aria-hidden /> : <Copy aria-hidden />}
                    {state.copied === target ? "Copied" : COPY_LABEL[target]}
                  </Button>
                ))}
              </div>
              {state.fallback ? <FallbackField value={textFor(offer, state.fallback)} multiline={state.fallback === "message"} /> : null}
              {offer.invitedAs ? (
                <p className="text-label text-text-tertiary">
                  The link suggests the name <span className="font-medium text-foreground">{offer.invitedAs}</span>. You can change it when
                  you approve.
                </p>
              ) : null}
            </div>
          ) : null}
          <p className="text-label text-text-tertiary">
            The link holds no secret: when they open it, their device shows a code, and a member of {slug} approves it.
          </p>
        </div>
      }
    />
  );
}

/** The controller: generate on request, copy with a visible result. */
export function InviteBox({ slug, clipboard, onClose }: { slug: string; clipboard?: ClipboardLike | null; onClose?: () => void }) {
  const [state, setState] = useState<InviteState>(IDLE_INVITE);
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (reset.current) clearTimeout(reset.current);
  }, []);
  const actions: InviteActions = {
    onName: (name) => setState((current) => ({ ...current, name })),
    onGenerate: () => {
      setState((current) => ({ ...current, busy: true, error: null, copied: null, fallback: null }));
      createShareOffer({ slug, invitedAs: state.name.trim() || undefined }).then(
        (offer) => setState((current) => ({ ...current, busy: false, offer })),
        (error: unknown) =>
          setState((current) => ({ ...current, busy: false, error: error instanceof Error ? error.message : String(error) })),
      );
    },
    onCopy: (target) => {
      if (!state.offer) return;
      const board = clipboard === undefined ? (typeof navigator === "undefined" ? null : (navigator.clipboard ?? null)) : clipboard;
      const secure = typeof window === "undefined" ? true : window.isSecureContext !== false;
      void copyText(textFor(state.offer, target), board, secure).then((result) => {
        setState((current) =>
          result === "copied"
            ? { ...current, copied: target, fallback: null }
            : { ...current, copied: null, fallback: target },
        );
        if (result === "copied") {
          if (reset.current) clearTimeout(reset.current);
          reset.current = setTimeout(() => setState((current) => ({ ...current, copied: null })), 2000);
        }
      });
    },
  };
  return <InviteBoxView state={state} actions={actions} slug={slug} onClose={onClose} />;
}
