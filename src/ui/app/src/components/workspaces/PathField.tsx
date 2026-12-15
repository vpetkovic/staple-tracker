/**
 * The folder browser's path field: one control with the folder list it filters. Typing filters
 * the list to folders that start with the last segment, the first match is the active option,
 * and its remainder shows as a ghost in the field; Tab accepts it. `~` is the home folder of the
 * computer that runs Staple. There is no second autocomplete popup.
 *
 * It is a `combobox` that controls the list (`aria-activedescendant`), which is what makes the
 * two one control for a screen reader. Below `md` its text is 16px so focus never zooms, and a
 * long path middle-truncates while the field is not focused.
 */
import { forwardRef, useState, type KeyboardEvent } from "react";
import { Folder } from "lucide-react";
import { cn } from "@/lib/utils";
import { splitPath } from "./workspaces-model";

export interface PathFieldProps {
  id: string;
  value: string;
  onChange: (text: string) => void;
  /** The rest of the first match, drawn after the caret. */
  ghost: string | null;
  onAcceptGhost: () => void;
  /** Down: into the list. */
  onDown: () => void;
  onEnter: () => void;
  listId: string;
  activeId: string | undefined;
  error: string | null;
  errorId: string;
  disabled?: boolean;
  label: string;
}

export const PathField = forwardRef<HTMLInputElement, PathFieldProps>(function PathField(
  { id, value, onChange, ghost, onAcceptGhost, onDown, onEnter, listId, activeId, error, errorId, disabled = false, label },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const { head, tail } = splitPath(value);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab" && !event.shiftKey && ghost) {
      event.preventDefault();
      onAcceptGhost();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      onDown();
    } else if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      onEnter();
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div
        className={cn(
          "group/path relative flex h-9 min-w-0 items-center gap-2 rounded-md border border-input bg-field px-3 shadow-xs hover:border-border-strong",
          "focus-within:border-ring focus-within:ring-(length:--rad-3) focus-within:ring-ring/50",
          error && "border-destructive ring-destructive/30",
          disabled && "opacity-60",
        )}
      >
        <Folder aria-hidden className="size-4 shrink-0 text-text-tertiary" />
        <div className="relative min-w-0 flex-1">
          {/* The ghost: the typed text, invisible, then the rest of the match, tertiary. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center overflow-hidden font-mono text-base whitespace-pre md:text-[13px]">
            <span className="invisible">{value}</span>
            {ghost ? <span data-path-ghost className="text-text-tertiary">{ghost}</span> : null}
          </div>
          {/* A phone's narrow field, not focused: the path middle-truncated, its last segment whole. */}
          {!focused && value !== "" ? (
            <div aria-hidden className="pointer-events-none absolute inset-0 hidden items-center font-mono text-base text-foreground max-md:flex">
              <span className="min-w-[3ch] truncate">{head}</span>
              <span className="shrink-0 truncate whitespace-pre">{tail}</span>
            </div>
          ) : null}
          <input
            ref={ref}
            id={id}
            data-path-field
            role="combobox"
            aria-label={label}
            aria-autocomplete="inline"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={disabled}
            value={value}
            placeholder="~/path/to/project"
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            className={cn(
              "relative h-8 w-full min-w-0 bg-transparent font-mono text-base text-foreground outline-none placeholder:text-text-tertiary md:text-[13px]",
              !focused && value !== "" && "max-md:text-transparent",
            )}
          />
        </div>
        {ghost ? (
          <kbd aria-hidden className="shrink-0 rounded border bg-surface-sunken px-1.5 font-mono text-caption text-text-tertiary">
            Tab
          </kbd>
        ) : null}
      </div>
      {error ? (
        <p id={errorId} data-path-error className="m-0 text-label text-[var(--plain-risk-fg)]">
          {error}
        </p>
      ) : null}
    </div>
  );
});
