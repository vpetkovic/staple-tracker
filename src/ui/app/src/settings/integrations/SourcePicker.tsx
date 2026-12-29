/**
 * The "+ Add" chip and what it opens: every repository, team and project the connections on
 * this computer can read, grouped by connection, filtered by the server as you type. Choosing
 * an item maps it to the row's workspace at once and keeps the picker open; choosing a checked
 * one unmaps it. cmdk gives the list its keys: arrows move, Enter toggles; Escape closes and
 * the popover hands focus back to the chip.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Plus } from "lucide-react";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { integrationRead, integrationWrite } from "@/lib/api";
import { cn } from "@/lib/utils";
import { providerName } from "@/integrations/link-state";
import type { ConnectionView } from "@/integrations/connection-status";
import { ConnectionStatusPill, ProviderMark } from "@/integrations/parts";
import type { ContainerKind } from "../../../../../core/integrations/contracts";
import { InlineError } from "../form/primitives";
import { azurePlaceName, containerKinds, pickerPlaceholder, pickerSections, type MappedTarget, type PickerPage } from "./integrations-model";

export function SourcePicker({ workspace, targets, connections, onChange }: {
  workspace: string;
  targets: MappedTarget[];
  connections: ConnectionView[];
  onChange: (targets: MappedTarget[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    // modal: the list portals outside the Settings dialog, whose scroll lock would otherwise
    // swallow wheel and touch over it. A modal popover takes the lock over while it is open.
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Add a source to ${workspace}`}
          className="relative inline-flex h-6 min-h-0 shrink-0 items-center gap-1 rounded-md border border-dashed px-2 text-label text-muted-foreground hover:border-border-strong hover:bg-surface-hover hover:text-foreground focus-ring aria-expanded:bg-surface-hover pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-2.5"
        >
          <Plus aria-hidden className="size-3" />
          Add
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side={connections.some(c => "pluginId" in c) ? "top" : "bottom"}
        collisionPadding={8}
        className="flex w-[min(340px,calc(100vw-16px))] max-h-[min(26rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden p-0"
      >
        <PickerBody workspace={workspace} targets={targets} connections={connections} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

type Slot = PickerPage & { loading: boolean; error: string | null };
const groupName = (c: ConnectionView) =>
  "pluginId" in c ? [providerName(c.providerId, c.provider?.label), c.label ?? c.account ?? c.host].join(" · ")
    : c.providerId === "linear"
    ? (c.health?.identity?.organization ?? c.health?.identity?.login ?? "Linear")
    : c.providerId === "azure_devops" ? azurePlaceName(c)
    : c.providerId === "clickup" ? (c.health?.identity?.organization ?? "ClickUp")
    : c.providerId === "monday" ? (c.health?.identity?.organization ?? c.host)
    : c.providerId === "jira" ? c.host
    : c.host === "github.com" ? c.account : `${c.account} · ${c.host}`;

function PickerBody({ workspace, targets, connections, onChange }: {
  workspace: string;
  targets: MappedTarget[];
  connections: ConnectionView[];
  onChange: (targets: MappedTarget[]) => void;
}) {
  const [text, setText] = useState("");
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  /** Bumped per query; an answer for an older query is dropped. */
  const generation = useRef(0);
  const readable = connections.filter((c) => (!("pluginId" in c) || c.available) && (!c.health || c.health.state === "ready"));
  const slotKey = (connectionId: string, kind: ContainerKind) => `${connectionId}:${kind}`;

  const load = (connection: ConnectionView, kind: ContainerKind, query: string, cursor: string | null, mine: number) => {
    const key = slotKey(connection.id, kind);
    setSlots((held) => ({ ...held, [key]: { items: cursor ? (held[key]?.items ?? []) : [], nextCursor: held[key]?.nextCursor ?? null, loading: true, error: null } }));
    integrationRead<PickerPage>({
      action: "containers",
      connectionId: connection.id,
      text: query || undefined,
      // The connection's first kind is its default and is left unnamed.
      containerKind: kind === containerKinds(connection)[0] ? undefined : kind,
      cursor: cursor ?? undefined,
    })
      .then((page) => {
        if (generation.current !== mine) return;
        setSlots((held) => ({ ...held, [key]: { items: [...(cursor ? (held[key]?.items ?? []) : []), ...page.items], nextCursor: page.nextCursor, loading: false, error: null } }));
      })
      .catch((caught: unknown) => {
        if (generation.current !== mine) return;
        setSlots((held) => ({ ...held, [key]: { items: held[key]?.items ?? [], nextCursor: null, loading: false, error: caught instanceof Error ? caught.message : String(caught) } }));
      });
  };

  // The ids, not the objects: a status poll replaces the list without changing who can be read.
  const readableIds = readable.map((c) => c.id).join(",");
  useEffect(() => {
    const mine = ++generation.current;
    const timer = setTimeout(
      () => {
        for (const c of readable) for (const kind of containerKinds(c)) load(c, kind, text.trim(), null, mine);
      },
      text ? 250 : 0,
    );
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, readableIds]);

  const toggle = async (connection: ConnectionView, item: { id: string; key: string; kind: ContainerKind; mapped: boolean }) => {
    if (pending) return;
    setPending(item.key);
    setWriteError(null);
    try {
      const answer = await integrationWrite<{ targets: MappedTarget[] }>(
        item.mapped ? { action: "unmap", targetKey: item.key } : { action: "map", connectionId: connection.id, containerId: item.id, containerKind: item.kind },
        workspace,
      );
      onChange(answer.targets);
    } catch (caught) {
      setWriteError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(null);
    }
  };

  // cmdk highlights nothing when results arrive after it mounted; keep the first result
  // highlighted until the person moves, so Enter works straight after typing.
  const firstKey = readable.flatMap((c) => containerKinds(c).flatMap((kind) => slots[slotKey(c.id, kind)]?.items ?? []))[0]?.key ?? "";
  const [active, setActive] = useState("");
  useEffect(() => setActive(firstKey), [firstKey]);

  return (
    <Command shouldFilter={false} loop value={active} onValueChange={setActive} className="min-h-0 flex-1 rounded-lg">
      <CommandInput autoFocus value={text} onValueChange={setText} placeholder={pickerPlaceholder(readable)} className="min-h-0 text-base md:text-body" />
      {writeError ? (
        <div className="border-b px-3 py-2">
          <InlineError>{writeError}</InlineError>
        </div>
      ) : null}
      <CommandList className="max-h-none min-h-0 flex-1 overscroll-contain">
        {connections.length === 0 ? (
          <p className="px-3 py-6 text-center text-label text-muted-foreground">Connect GitHub, Linear, Azure DevOps, ClickUp, monday.com or Jira above to choose sources.</p>
        ) : null}
        {connections.map((connection) => {
          const ready = readable.includes(connection);
          const pages = Object.fromEntries(containerKinds(connection).flatMap((kind) => {
            const slot = slots[slotKey(connection.id, kind)];
            return slot ? [[kind, slot]] : [];
          })) as Partial<Record<ContainerKind, PickerPage>>;
          return (
            <div key={connection.id} data-picker-connection={connection.providerId} className="border-b last:border-b-0">
              <div className="flex items-center gap-2 px-3 pt-2.5 pb-1 text-label font-medium">
                <ProviderMark providerId={connection.providerId} />
                <span className="truncate">{groupName(connection)}</span>
              </div>
              {!ready ? (
                <div className="space-y-1.5 px-3 pb-3">
                  <ConnectionStatusPill health={connection.health} />
                  {connection.health?.message ? <p className="text-label text-muted-foreground">{connection.health.message}</p> : null}
                </div>
              ) : (
                pickerSections(connection, pages, targets).map((section) => {
                  const slot = slots[slotKey(connection.id, section.kind)]!;
                  return (
                    <CommandGroup key={section.kind} heading={section.label ?? undefined} className="px-1 pt-0 pb-1.5 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-text-tertiary">
                      {section.items.map((item) => (
                        <CommandItem
                          key={item.key}
                          value={item.key}
                          onSelect={() => void toggle(connection, item)}
                          className="h-8 gap-2 rounded-md px-2 text-body pointer-coarse:h-9"
                        >
                          <span className="min-w-0 flex-1 truncate" title={item.name}>
                            {item.name}
                          </span>
                          {pending === item.key ? (
                            <Loader2 aria-hidden className="size-4 animate-spin" />
                          ) : item.mapped ? (
                            <>
                              <Check aria-hidden className="size-4 text-foreground" />
                              <span className="sr-only">, chosen</span>
                            </>
                          ) : null}
                        </CommandItem>
                      ))}
                      {slot.loading ? (
                        <p className="flex items-center gap-2 px-2 py-1.5 text-label text-muted-foreground">
                          <Loader2 aria-hidden className="size-3.5 animate-spin" />
                          Loading…
                        </p>
                      ) : null}
                      {!slot.loading && !slot.error && section.items.length === 0 ? (
                        <p className="px-2 py-1.5 text-label text-text-tertiary">{text.trim() ? "No matches" : "Nothing here yet"}</p>
                      ) : null}
                      {slot.error ? (
                        <div className="px-2 py-1.5">
                          <InlineError>{slot.error}</InlineError>
                        </div>
                      ) : null}
                      {section.nextCursor && !slot.loading ? (
                        <CommandItem
                          value={`${connection.id}:${section.kind}:more`}
                          onSelect={() => load(connection, section.kind, text.trim(), section.nextCursor, generation.current)}
                          className={cn("h-8 rounded-md px-2 text-label text-muted-foreground pointer-coarse:h-9")}
                        >
                          Show more
                        </CommandItem>
                      ) : null}
                    </CommandGroup>
                  );
                })
              )}
            </div>
          );
        })}
      </CommandList>
    </Command>
  );
}
