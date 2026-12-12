import { useEffect, useState } from "react";
import { onLinkExternal, type LinkExternalRequest } from "@/lib/shell-events";
import { useSessionNav } from "@/lib/session";
import { useBackToClose } from "@/lib/back-to-close";
import { lazyNamed } from "@/lib/lazy";

/** The picker loads the first time something asks to link. */
const LinkExternalPicker = lazyNamed(() => import("./LinkExternalPicker"), "LinkExternalPicker").Component;
export function LinkExternalMount() {
  const session = useSessionNav();
  const [request, setRequest] = useState<LinkExternalRequest | null>(null);
  useEffect(() => onLinkExternal(setRequest), []);
  useBackToClose(request !== null, () => setRequest(null));
  if (!request) return null;
  return (
    <LinkExternalPicker
      initialWorkspace={
        request.workspace ||
        session.ws ||
        (session.workspaces.length === 1 ? session.workspaces[0]!.slug : "")
      }
      initialRef={request.ref}
      initialKind={request.kind}
      onClose={() => setRequest(null)}
    />
  );
}
