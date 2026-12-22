import type { Page } from "playwright-core";

/** Pick a tab through the same strip or overflow menu a reader sees. */
export async function selectDetailTab(page: Page, id: string) {
  const strip = page.locator("[data-detail-tabs]");
  const trigger = strip.locator(`[data-tab-trigger="${id}"]`);
  await trigger.waitFor({ state: "attached" });
  if (await trigger.isVisible()) {
    await trigger.click();
  } else {
    await strip.locator("[data-tab-more]").click();
    await page.locator(`[data-tab-more-item="${id}"]`).click();
  }
  await strip.locator(`[data-tab-trigger="${id}"][aria-selected="true"]`).waitFor();
}
