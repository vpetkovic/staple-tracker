import type {ReactNode} from 'react';
import Scene, {type SceneOptions} from './Scene';
import {Agent, Chip, List, Meter, Row, Swap, Wide} from './parts';
import styles from './AutopilotRun.module.css';

/** Two local runs share a milestone. Only the owner waits to check the goal. */
export default function AutopilotRun(options: SceneOptions): ReactNode {
  return (
    <Scene
      label="Two runs work on Multi-tenant beta. Claude finishes APP-2 and APP-5 in app. The owner waits to check the goal while Codex works on SDK-3 in sdk."
      title="Autopilot · APP-11"
      meta="2 runs"
      timeline={[450, 1450, 2400, 3300]}
      {...options}>
      {(step) => {
        const done = step >= 3 ? 2 : step >= 2 ? 1 : 0;
        return (
          <>
            <div className={styles.head}>
              <span className={styles.scope}>Multi-tenant beta</span>
              <span className={styles.count}>2 workspaces</span>
            </div>
            <div className={styles.stream}>
              <Agent name="claude" />
              <span>app · owner</span>
              <Meter value={done / 2} />
              <span className={styles.count}>{done}/2</span>
            </div>
            <List>
              <Row
                id="APP-2"
                status={step >= 2 ? 'done' : step >= 1 ? 'active' : 'ready'}
                title="Tenant IDs"
                lit={step === 1}
                trail={<Chip tone="info">Contract · SDK-3</Chip>}
              />
              <Row id="APP-5" status={step >= 3 ? 'done' : step >= 2 ? 'active' : 'ready'} title="Rate limits" lit={step === 2} />
            </List>
            <div className={styles.stream}>
              <Agent name="codex" />
              <span>sdk</span>
              <Meter value={0} />
              <span className={styles.count}>0/1</span>
            </div>
            <List>
              <Row
                id="SDK-3"
                status={step >= 1 ? 'active' : 'ready'}
                title="Tenant types"
                lit={step >= 1}
                trail={<Chip tone="accent">Agreed<Wide>at r1</Wide></Chip>}
              />
            </List>
            <div className={styles.foot}>
              <Swap
                on={step >= 4}
                before={<span>Each run takes work from its own queue.</span>}
                after={
                  <>
                    <Chip tone="warn">Waiting on SDK-3</Chip>
                    <span>Goal check <Wide>in app</Wide></span>
                  </>
                }
                block
              />
            </div>
          </>
        );
      }}
    </Scene>
  );
}
