import type {ReactNode} from 'react';
import Scene, {type SceneOptions} from './Scene';
import {Chip, List, Meter, Reveal, StatusGlyph, Swap} from './parts';
import styles from './MilestoneGoal.module.css';

/** A confirmed source change prompts both a consumer review and a fresh checkpoint judgment. */
export default function MilestoneGoal(options: SceneOptions): ReactNode {
  return (
    <Scene
      label="Multi-tenant beta. SDK-3 advances from r1 to r3. APP-2 is behind. Reviewers can verify, file a follow-up or mark it not affected. The tenant isolation checkpoint needs separate re-verification."
      title="Milestone · APP-11"
      meta="Due 14 Nov"
      timeline={[900, 1650, 2400]}
      {...options}>
      {(step) => {
        const changed = step >= 1;
        return (
          <>
            <div className={styles.head}>
              <span className={styles.name}>Multi-tenant beta</span>
              <span className={styles.figure}>Goal <strong>{changed ? 1 : 2}/2</strong> met</span>
            </div>
            <Meter value={changed ? 0.5 : 1} className={styles.meter} />
            <List>
              <div className={styles.criterion}>
                <StatusGlyph status="done" />
                <span>Rate limits</span>
                <Chip tone="accent">APP-5</Chip>
              </div>
              <div className={styles.criterion}>
                <StatusGlyph status={changed ? 'backlog' : 'done'} />
                <span>
                  Tenant isolation
                  <span className={styles.relation}>Verified with APP-2</span>
                </span>
                <Swap
                  on={changed}
                  align="end"
                  before={<Chip tone="accent">Met at r1</Chip>}
                  after={<Chip tone="warn">To re-verify</Chip>}
                />
              </div>
            </List>
            <Reveal on={step >= 2} className={styles.review}>
              <div className={styles.head}>
                <span>APP-2 · SDK-3 · r1 → r3</span>
                <Chip tone="warn">Behind</Chip>
              </div>
              <div className={styles.path}>schemas/tenant.ts</div>
              <Reveal on={step >= 3} className={styles.actions}>
                <Chip tone="accent">Verify</Chip>
                <Chip>File follow-up</Chip>
                <Chip>Not affected</Chip>
              </Reveal>
            </Reveal>
          </>
        );
      }}
    </Scene>
  );
}
