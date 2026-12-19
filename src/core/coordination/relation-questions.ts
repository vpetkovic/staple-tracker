/** The question is asked from the dependent ticket. Verification points from work to a checkpoint. */
export const relationQuestions = [
  { type: "blocks", label: "Blocks", question: "It cannot start until the other is done",
    effect: "Holds the start until the other is done." },
  { type: "contract", label: "Contract", question: "It can start once the other's interface is agreed",
    effect: "Holds the start until the interface is agreed." },
  { type: "verified-with", label: "Verified with", question: "It is only done once verified together at a checkpoint",
    effect: "Never holds the start. Check the work together at this checkpoint." },
  { type: "may-affect", label: "May affect", question: "A change to the other may need a re-check here",
    effect: "Holds nothing. A change to the other may need a re-check here." },
] as const;
export type RelationChoice = (typeof relationQuestions)[number]["type"];

export const relationHelp = [
  "How does it depend on the other?",
  ...relationQuestions.map(item => item.question + " → " + item.type),
  "Give the producer first, then the dependent ticket. For verified-with, give the ticket first, then the milestone and a checkpoint.",
].join("\n");
