import { isDefaultNavOrder } from "@/lib/nav-order";
import { navigationStore, useNavigation } from "@/lib/navigation-store";

/** Reset, and whether the order is the default already. Its button then says so and stays reachable, so pressing it does not drop the focus. */
export function useNavigationReset(): { atDefault: boolean; reset: () => void } {
  const atDefault = isDefaultNavOrder(useNavigation().value);
  return { atDefault, reset: () => (atDefault ? undefined : navigationStore.change("")) };
}
