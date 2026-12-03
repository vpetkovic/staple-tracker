import type {DemoSnapshot} from './protocol.js';

export type DemoInteraction =
  | {event: 'demo_opened'}
  | {event: 'demo_reply_clicked'; reply_id: string}
  | {event: 'demo_inspect_clicked'; surface: 'plan' | 'workspace'};
export type DemoTracker = (interaction: DemoInteraction, snapshot: DemoSnapshot) => void;
export type DemoCapture = (event: string, properties: Record<string, string | number>) => void;
export interface DemoAnalyticsConfig {key: string; host: string; debug: boolean}

/** Debug uses the same payload but never loads PostHog or sends an event. */
export function createDemoTracker(
  config: DemoAnalyticsConfig,
  load: () => Promise<DemoCapture>,
  log: DemoCapture = (event, properties) => console.info('[demo analytics]', event, properties),
): DemoTracker {
  if (!config.debug && !config.key) return () => {};
  const capture = config.debug ? Promise.resolve(log) : load().catch(() => null);
  return (interaction, snapshot) => {
    const {event, ...detail} = interaction;
    const properties = {
      demo_version: 'poc-1', demo_stage: snapshot.stage,
      demo_path: snapshot.path ?? 'undecided', demo_step: snapshot.stepNumber,
      ...detail,
    };
    // Analytics is optional: SDK failures must not interrupt the walkthrough.
    void capture.then(send => { send?.(event, properties); }).catch(() => {});
  };
}
