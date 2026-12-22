import { createContext, useContext, useMemo } from "react";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import type { AuthError } from "@/lib/api";
import type { IssueDetail } from "@/lib/types";
import { cn } from "./parts/cn";
import { DetailTabStrip } from "./tabs/DetailTabStrip";
import type { TabIntent } from "./tabs/open-tab";
import { useTabFrame, type DrawerTabs } from "./use-tab-frame";

/**
 * Why the active tab was opened, beyond its id: an anchor (Connections at Pull requests), a lens
 * (Connections on Map), or "focus the comment box" (Activity). Read it on mount or when it
 * changes, act on it, then clear it so a later visit does not act again. Outside a drawer (a
 * record page) there is never one.
 */
export interface TabIntentValue {
  tabIntent: TabIntent | null;
  clearTabIntent: () => void;
}

const NO_INTENT: TabIntentValue = { tabIntent: null, clearTabIntent: () => {} };
const TabIntentContext = createContext<TabIntentValue>(NO_INTENT);

/** The arrival intent for the tab that is open now, or null. */
export function useTabIntent(): TabIntentValue {
  return useContext(TabIntentContext);
}

/**
 * The tab strip and the panels. The strip is sticky, so it is still reachable a thousand rows
 * into an activity feed, and is the same underlined line on a desk and a phone: the tabs that
 * fit, then More for the rest (DetailTabStrip). Activation is manual: arrow keys move the focus
 * along the strip, Enter or Space opens a tab, so roving never mounts every tab passed over.
 *
 * Switching tabs never moves the strip (tab-scroll.ts): a strip in view is left alone, and a
 * strip that was stuck stays stuck with the new tab starting right under it. A switch made
 * while scrolled gives the panels just enough reserve that a loading or short tab cannot clamp
 * the scroll; it shrinks away as the reader scrolls back up.
 */
export function DetailTabs({
  drawerTabs,
  detail,
  sheet,
  refresh,
  onAuthError,
}: {
  drawerTabs?: DrawerTabs;
  detail: IssueDetail;
  sheet: boolean;
  refresh: () => void;
  onAuthError: (error: AuthError) => void;
}) {
  const { sentinelRef, panelsRef, reserve, selectTab, holdScroll, stuck, active, tabs, tabIntent, clearTabIntent } = useTabFrame(detail, drawerTabs);
  const items = useMemo(() => tabs.map((t) => ({ id: t.id, label: t.label, count: t.count?.(detail) ?? null })), [tabs, detail]);
  const intent = useMemo(() => ({ tabIntent, clearTabIntent }), [tabIntent, clearTabIntent]);

  return (
    <TabIntentContext.Provider value={intent}>
      <Tabs value={active} onValueChange={selectTab} activationMode="manual" className="mt-4 gap-0">
        {/* Zero-height marker just above the strip: once it scrolls out, the strip is stuck
            and content runs under it, so the strip grows a shadow to separate the two. */}
        <div ref={sentinelRef} aria-hidden className="h-0" />
        <div
          className={cn("sticky top-0 z-10 border-b bg-card transition-[border-color,box-shadow] duration-150", sheet && "-mx-4 px-4")}
          data-detail-tabs=""
          data-stuck={stuck ? "" : undefined}
        >
          <DetailTabStrip sheet={sheet} label="Issue detail tabs" items={items} active={active} />
        </div>
        <div ref={panelsRef} data-detail-tabpanels="" style={reserve !== null ? { minHeight: reserve } : undefined}>
          {tabs.map((definition) => {
            const Tab = definition.component;
            return (
              <TabsContent key={definition.id} value={definition.id} className={sheet ? "pt-5" : "pt-6"}>
                <Tab
                  detail={detail}
                  workspace={detail.workspace}
                  onAuthError={onAuthError}
                  refresh={refresh}
                  holdScroll={holdScroll}
                  // Radix can keep the outgoing panel mounted while the new one opens.
                  tabIntent={definition.id === active ? tabIntent : null}
                  clearTabIntent={clearTabIntent}
                />
              </TabsContent>
            );
          })}
        </div>
      </Tabs>
    </TabIntentContext.Provider>
  );
}
