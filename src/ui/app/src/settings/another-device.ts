/**
 * IS THIS PAGE OPEN FROM ANOTHER DEVICE? One answer for every section of Settings.
 *
 * The server takes writes only from the origins it names (`/api/bootstrap` `writeOrigins`); a
 * page anywhere else (a phone over the tailnet, `localhost` through a port-forward) has every
 * write refused by the Origin check, whichever section it is in. Usage & budget worked this
 * out for itself; this lifts the same two steps so every section can say "read-only here" the
 * same way before anyone presses anything:
 *
 *   1. the hostname's guess, at once (`remoteFromLocation`);
 *   2. the exact answer once the server has named its write origins (`remoteFromOrigins`).
 *
 * The origins are read once per page load and shared. A failed read keeps the guess and is
 * asked again by the next section that mounts; the server still refuses what it must.
 */
import { useEffect, useState } from "react";
import { getBootstrap } from "@/lib/api";
import { remoteFromLocation, remoteFromOrigins } from "./telemetry-settings";

let origins: Promise<readonly string[] | undefined> | null = null;

function writeOrigins(): Promise<readonly string[] | undefined> {
  origins ??= getBootstrap()
    .then((bootstrap) => bootstrap.writeOrigins)
    .catch(() => {
      origins = null;
      return undefined;
    });
  return origins;
}

export function useViewedFromAnotherDevice(): boolean {
  const where = typeof location === "undefined" ? undefined : location;
  const [remote, setRemote] = useState(() => remoteFromLocation(where));
  useEffect(() => {
    if (!where) return;
    let live = true;
    void writeOrigins().then((named) => {
      if (live && named) setRemote(remoteFromOrigins(where.origin, named));
    });
    return () => {
      live = false;
    };
  }, [where]);
  return remote;
}
