import { Tabs, TabsContent } from "@/components/ui/tabs";
import type { AuthError } from "@/lib/api";
import type { IssueDetail } from "@/lib/types";
import { cn } from "./parts/cn";
import { DetailTabStrip } from "./tabs/DetailTabStrip";
import { useTabFrame, type DrawerTabs } from "./use-tab-frame";

/**
 * The tab strip. Sticky, so it is still reachable a thousand rows into an activity feed. On
 * a desk it is an underlined strip; on the phone a scrollable segmented control that never
 * clips a label mid-word: the edges fade while there is more to scroll, and the active tab
 * is scrolled into view.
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
  const { sentinelRef, panelsRef, reserve, selectTab, holdScroll, stuck, active, tabs } = useTabFrame(detail, drawerTabs);

  return (
    <Tabs value={active} onValueChange={selectTab} className={cn("gap-0", sheet ? "mt-5" : "mt-8")}>
      {/* Zero-height marker just above the strip: once it scrolls out, the strip is stuck
          and content runs under it, so the strip grows a hairline to separate the two. */}
      <div ref={sentinelRef} aria-hidden className="h-0" />
      <div
        className={cn("sticky top-0 z-10 bg-card transition-[border-color,box-shadow] duration-150", sheet ? "-mx-4 border-b border-transparent px-4 py-2" : "border-b")}
        data-detail-tabs=""
        data-stuck={stuck ? "" : undefined}
      >
        <DetailTabStrip sheet={sheet} label="Issue detail tabs" items={tabs.map((t) => ({ id: t.id, label: t.label, count: t.count?.(detail) ?? null }))} active={active} />
      </div>
      <div ref={panelsRef} data-detail-tabpanels="" style={reserve !== null ? { minHeight: reserve } : undefined}>
        {tabs.map((definition) => {
          const Tab = definition.component;
          return (
            <TabsContent key={definition.id} value={definition.id} className="pt-5">
              <Tab detail={detail} workspace={detail.workspace} onAuthError={onAuthError} refresh={refresh} holdScroll={holdScroll} />
            </TabsContent>
          );
        })}
      </div>
    </Tabs>
  );
}
