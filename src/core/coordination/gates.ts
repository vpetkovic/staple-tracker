/** Start dependencies also participate in cycle checks. Advisory and checkpoint links do neither. */
const gates = ["blocks", "contract"] as const;
export const startGateSql = "(" + gates.map(type => "'" + type + "'").join(", ") + ")";
export function gatesStart(type: string): boolean {
  return gates.some(gate => type === gate);
}
