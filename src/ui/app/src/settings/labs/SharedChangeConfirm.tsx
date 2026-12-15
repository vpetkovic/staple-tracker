/**
 * THE CONFIRMATION BEFORE A SHARED CHANGE. A workspace experiment in a shared workspace changes
 * other people's Staple, so the press asks first, on and off: the workspace by name, its members
 * with their discs, how many members and devices, what the change does and what stays. It is the
 * settings sheet's own `ConfirmDialog` (focus starts on Cancel, Escape cancels only the dialog,
 * phone Back cancels it) with a sunken list of facts. The confirm button says the action and the
 * reach, and is the default button: nothing is destroyed.
 *
 * When a poll shows the flag already has the value the dialog is about to set, it changes in
 * place to say so, with one button, Close.
 */
import { ConfirmDialog } from "../form/ConfirmDialog";
import type { ConfirmCopy } from "./labs-model";

export function ConfirmFacts({ copy, names }: { copy: ConfirmCopy; names: readonly string[] }) {
  if (copy.stale) return null;
  return (
    <>
      <dl data-labs-confirm-facts className="m-0 mt-3 grid grid-cols-[minmax(6rem,max-content)_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-surface-sunken px-3 py-2.5 text-label dark:bg-black/[0.18]">
        {copy.facts.map((fact) => (
          <div key={fact.label} className="contents">
            <dt className="text-text-tertiary">{fact.label}</dt>
            <dd className="m-0 min-w-0 break-words text-text-secondary">
              {fact.label === "Reaches" ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span aria-hidden className="inline-flex -space-x-1">
                    {names.slice(0, 4).map((name) => (
                      <span key={name} className="flex size-[18px] items-center justify-center rounded-full border border-popover bg-surface-selected text-[9px] font-semibold text-foreground uppercase">
                        {name.slice(0, 1)}
                      </span>
                    ))}
                  </span>
                  {fact.value}
                </span>
              ) : (
                fact.value
              )}
            </dd>
          </div>
        ))}
      </dl>
      {copy.line ? <p className="mt-2 text-label text-text-tertiary">{copy.line}</p> : null}
    </>
  );
}

export function SharedChangeConfirm({
  open,
  copy,
  names,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  copy: ConfirmCopy | null;
  names: readonly string[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!copy) return null;
  return (
    <ConfirmDialog
      open={open}
      title={copy.title}
      description={copy.description}
      confirmLabel={busy ? copy.busyLabel : copy.confirmLabel}
      cancelLabel={copy.stale ? "Close" : "Cancel"}
      noChoice={copy.stale}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <ConfirmFacts copy={copy} names={names} />
    </ConfirmDialog>
  );
}
