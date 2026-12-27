/** What the draft would have done with tickets already finished. */
import { FlaskConical } from "lucide-react";
import { EmptyState } from "@/components/plain/States";

export function TestResults() {
  return <EmptyState size="pane" icon={FlaskConical} title="Testing a draft arrives soon" className="py-16">It will run the draft against finished tickets and show where it would refuse one or send it another way.</EmptyState>;
}
