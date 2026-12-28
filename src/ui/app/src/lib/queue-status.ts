/**
 * WHAT THE NAVIGATION KNOWS ABOUT THE QUEUE, for the scope on screen: read once for the page
 * (App.tsx) as the runs are, once per change and never per poll, and worded by `lib/nav-status.ts`.
 * Until the first answer, after a failed read and outside `<App/>` there is no mark: never a zero.
 */
import { createContext, use } from "react";
import { NO_QUEUE_STATUS, type QueueStatus } from "./nav-status";

export const QueueStatusContext = createContext<QueueStatus>(NO_QUEUE_STATUS);

/** Queue's mark and next pick in the page's scope. */
export const useQueueStatus = (): QueueStatus => use(QueueStatusContext);
