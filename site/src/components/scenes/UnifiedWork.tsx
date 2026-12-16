import type {ReactNode} from 'react';
import clsx from 'clsx';
import Scene, {type SceneOptions} from './Scene';
import {Chip, List, Meter, Row, StatusGlyph, Wide, type Status} from './parts';
import styles from './UnifiedWork.module.css';

const NOUNS = ['Tasks', 'Features', 'Milestones'] as const;
const TASKS: {id: string; title: string; status: Status}[] = [
  {id: 'APP-2', title: 'Tenant id on every table', status: 'done'},
  {id: 'APP-3', title: 'Scope queries by tenant', status: 'active'},
  {id: 'APP-4', title: 'Tenant-aware billing', status: 'backlog'},
];
const TRACK = ['Idea', 'Exploring', 'Shaped', 'Started', 'Shipped'];

/** The milestone's signpost chip, as a task row shows it beside its horizon. */
function Signpost(): ReactNode {
  return (
    <span className={styles.signpost}>
      <svg viewBox="0 0 16 16" width="12" height="12">
        <path d="M8 1.75v12.5M8 3.25h4.5l1.5 1.75-1.5 1.75H8M8 8.25H3.5L2 10l1.5 1.75H8" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      </svg>
      <Wide>Multi-tenant beta</Wide>
    </span>
  );
}

/** One page at a time: the others hold their place in the same box. */
function Pane({on, children}: {on: boolean; children: ReactNode}): ReactNode {
  return <div className={clsx(styles.pane, on && styles.paneOn)}>{children}</div>;
}

/** The unified workflow: Tasks in List and Graph, a feature's track, and a milestone. */
export default function UnifiedWork(options: SceneOptions): ReactNode {
  return (
    <Scene
      label="Three kinds of work in the rail: Tasks, Features and Milestones. Tasks lists APP-2, APP-3 and APP-4, each on the horizon Now and in the milestone Multi-tenant beta, then switches to its Graph lens, where APP-3 waits on APP-2 and APP-4 waits on APP-3. The feature Multi-tenancy is started on its track from idea to shipped. The milestone Multi-tenant beta gathers the feature and a task from elsewhere, one of three tasks done."
      title="staple"
      meta="Labs"
      timeline={[500, 1250, 2050, 2850]}
      {...options}>
      {(step) => {
        const noun = step >= 3 ? 2 : step >= 2 ? 1 : 0;
        return (
          <div className={styles.wrap}>
            <ul className={styles.rail}>
              {NOUNS.map((name, i) => (
                <li key={name} className={clsx(styles.noun, i === noun && styles.nounOn)}>
                  {name}
                </li>
              ))}
            </ul>
            <div className={styles.stage}>
              <Pane on={noun === 0}>
                <div className={styles.head}>
                  <span className={styles.page}>Tasks</span>
                  <span className={styles.lens}>
                    <span className={clsx(styles.lensItem, step < 1 && styles.lensOn)}>List</span>
                    <span className={clsx(styles.lensItem, step >= 1 && styles.lensOn)}>Graph</span>
                  </span>
                </div>
                <div className={styles.views}>
                  <div className={clsx(styles.view, step < 1 && styles.viewOn)}>
                    <List>
                      {TASKS.map((task) => (
                        <Row
                          key={task.id}
                          id={task.id}
                          status={task.status}
                          title={task.title}
                          trail={
                            <>
                              <span className={styles.horizon}>
                                ◇<Wide>&nbsp;Now</Wide>
                              </span>
                              <Signpost />
                            </>
                          }
                        />
                      ))}
                    </List>
                  </div>
                  <div className={clsx(styles.view, styles.graph, step >= 1 && styles.viewOn)}>
                    {TASKS.map((task, i) => (
                      <span key={task.id} className={styles.graphCell}>
                        {i > 0 && (
                          <svg className={styles.edge} viewBox="0 0 24 10" width="24" height="10">
                            <path d="M1 5h20M17 1.5 21 5l-4 3.5" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                        <span className={styles.node}>
                          <StatusGlyph status={task.status} />
                          <span className={styles.nodeId}>{task.id}</span>
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </Pane>
              <Pane on={noun === 1}>
                <div className={styles.head}>
                  <span className={styles.page}>Multi-tenancy</span>
                  <Chip tone="info">Started</Chip>
                </div>
                <ol className={styles.track}>
                  {TRACK.map((name, i) => (
                    <li key={name} className={clsx(styles.rung, i <= 3 && styles.rungReached, i === 3 && styles.rungOn)}>
                      <span className={styles.dot} />
                      <span className={styles.rungName}>{name}</span>
                    </li>
                  ))}
                </ol>
                <div className={styles.figures}>
                  <span>
                    <strong>1 of 3</strong> tasks done
                  </span>
                  <span>
                    <strong>◇ Now</strong> <Wide>horizon</Wide>
                  </span>
                </div>
              </Pane>
              <Pane on={noun === 2}>
                <div className={styles.head}>
                  <span className={styles.page}>Multi-tenant beta</span>
                  <span className={styles.due}>
                    <Wide>Due 14 Nov</Wide>
                  </span>
                </div>
                <div className={styles.progress}>
                  <span className={styles.figure}>
                    <strong>1 of 4</strong> done
                  </span>
                  <Meter value={1 / 4} on={step >= 4} />
                </div>
                <List>
                  <Row id="APP-1" status="active" title="Multi-tenancy" epic trail={<Chip>Feature</Chip>} />
                  <Row id="APP-9" status="ready" title="Audit tenant access" trail={<Chip>Task</Chip>} />
                </List>
              </Pane>
            </div>
          </div>
        );
      }}
    </Scene>
  );
}
