import type {ReactNode} from 'react';
import Scene, {type SceneOptions} from './Scene';
import {Reveal, Typed} from './parts';
import styles from './PluginAccess.module.css';

/** Excerpts from enabling the release notes template in the plugin guide. */
export default function PluginAccess(options: SceneOptions): ReactNode {
  return (
    <Scene
      label="The release notes plugin requests task.list to find completed tasks for a draft. You grant it access in the demo workspace."
      title="Release notes"
      meta="CLI · demo"
      timeline={[400, 1450, 2400, 2800]}
      {...options}>
      {(step) => (
        <div className={styles.terminal}>
          <div className={styles.command}>
            <span className={styles.accent}>$</span>
            <span>
              staple plugins enable example.release-notes <span className={styles.flag}>--ws demo</span>{' '}
              <span className={styles.flag}>--grant task.list</span>
            </span>
          </div>
          <Reveal on={step >= 1} className={styles.request}>
            Requests
            <div><span className={styles.accent}>task.list</span>: Find completed tasks for the draft.</div>
          </Reveal>
          <Reveal on={step >= 2} from="none">
            Enable this plugin and grant task.list? [y/N]&nbsp;<Typed on={step >= 3} className={styles.accent}>y</Typed>
          </Reveal>
          <Reveal on={step >= 4}>
            Enabled example.release-notes in workspace demo.
            <div className={styles.accent}>Granted access: task.list</div>
          </Reveal>
        </div>
      )}
    </Scene>
  );
}
