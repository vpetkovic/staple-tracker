import type {ReactNode} from 'react';
import Scene, {type SceneOptions} from './Scene';
import {Agent, Chip, List, Reveal, Row, Swap, Typed, Wide} from './parts';
import styles from './QueuePickup.module.css';

/** The first claim holds a second ticket that would change the same file. */
export default function QueuePickup({fade = 'bottom', ...options}: SceneOptions): ReactNode {
  return (
    <Scene
      label="Claude takes APP-2 speculatively against the agreed SDK-3 contract. APP-3 overlaps on tenant.ts, so the app queue holds it and offers APP-5 next."
      title="Queue · app"
      meta="Overlaps: hold"
      timeline={[350, 1300, 2200, 3000]}
      fade={fade}
      {...options}>
      {(step) => (
        <>
          <div className={styles.ask}>
            <span className={styles.command}>
              <Agent name="claude" />
              <span className={styles.prompt}>$</span>
              <Typed on={step >= 1}>staple queue next</Typed>
            </span>
            <Reveal on={step >= 2} from="left" className={styles.answer}>
              next APP-2 · Contract SDK-3<Wide> · agreed at r1</Wide>
            </Reveal>
          </div>
          <List>
            <Row
              lead="1"
              id="APP-2"
              status={step >= 3 ? 'active' : 'ready'}
              title="Tenant IDs"
              lit={step >= 2}
              trail={
                <>
                  <Chip tone="info">Speculative</Chip>
                  <Swap
                    on={step >= 3}
                    align="end"
                    before={<Chip>Next up</Chip>}
                    after={<Agent name="claude" />}
                  />
                </>
              }
            />
            <Row
              lead="2"
              id="APP-3"
              status={step >= 3 ? 'backlog' : 'ready'}
              title="Queries"
              trail={
                <Reveal on={step >= 3} from="none" inline>
                  <Chip tone="warn">Held · overlaps APP-2</Chip>
                </Reveal>
              }
            />
            <Row
              lead="3"
              id="APP-5"
              status="ready"
              title="Rate limits"
              trail={
                <Reveal on={step >= 4} from="none" inline>
                  <Chip>Next up</Chip>
                </Reveal>
              }
            />
          </List>
          <Reveal on={step >= 3} className={styles.overlap}>
            <span>APP-2 + APP-3</span>
            <span>tenant.ts</span>
          </Reveal>
        </>
      )}
    </Scene>
  );
}
