/** What a flow may be called. Pure, so the page says it of a name as it is typed in the words a save refuses it with. */
import { canonicalIdeaRef } from "../idea-numbers.js";
import { STAPLE_DEFAULT_FLOW, STAPLE_DEFAULT_FLOW_ID } from "./staple-default.js";

export const isStaplesName = (name: string): boolean => [STAPLE_DEFAULT_FLOW_ID, STAPLE_DEFAULT_FLOW.name.toLowerCase()].includes(name.toLowerCase());

/** Why no flow is saved under this name in the workspace of this ticket prefix; null when one can be. An empty one is a problem only publishing refuses. */
export function flowNameProblem(name: string, prefix: string): string | null {
  const said = name.trim();
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return "A flow's name is one line of text.";
  if (/^\d+$/.test(said) || /^[a-z]+-\d+$/i.test(said) || canonicalIdeaRef(said, prefix)) return `"${said}" is how a ticket is named. Give the flow another name.`;
  return isStaplesName(said) ? `"${said}" is Staple's own flow. Give this one another name.` : null;
}
