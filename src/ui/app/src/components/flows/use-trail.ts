import { useCallback } from "react";
import type { FlowTrail } from "../../../../../core/flow-tickets";
import { getFlowTrail, type AuthError } from "@/lib/api";
import { useResource, type Resource } from "@/lib/useStaple";

/** A ticket's trail, read again with the page. While it has to `wait`, what was read is kept and nothing is asked. */
export function useTrail(workspace: string, ref: string | null, version: number, onAuthError: (error: AuthError) => void, wait = false): Resource<FlowTrail | null> {
  const load = useCallback((signal?: AbortSignal) => (ref === null ? Promise.resolve(null) : getFlowTrail(workspace, ref, signal).then(({ trail }) => trail)), [workspace, ref]);
  return useResource(load, [workspace, ref, version], onAuthError, `${workspace}/${ref}`, wait, { stable: true });
}
