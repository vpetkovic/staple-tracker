import type { PageDetail } from "./data";

export interface PageSource {
  ws: string;
  ref: string;
  key: string;
  title: string;
  projectId?: string | null;
}

export type PageDialog = { kind: "new"; initialFile?: File; source?: PageSource } | ({
  ws: string;
  page: PageDetail;
} & ({ kind: "details" | "link" | "retract" | "restore" } | { kind: "revert"; revision: number }));

export const PAGE_DIALOG = "staple:page-dialog";

export function openPageDialog(request: PageDialog) {
  window.dispatchEvent(new CustomEvent(PAGE_DIALOG, { detail: request }));
}

export function newPage() {
  openPageDialog({ kind: "new" });
}
