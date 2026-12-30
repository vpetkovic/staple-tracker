import type {ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import {
  FEATURES,
  LANDING_ITEMS_PER_PILLAR,
  PILLARS,
  sortFeatures,
} from '@site/src/data/featureCatalog';
import blendStyles from '../Blend.module.css';
import styles from './FeatureMatrixBand.module.css';

export default function FeatureMatrixBand(): ReactNode {
  const shipped = FEATURES.filter((f) => f.status === 'shipped');
  const labs = FEATURES.filter((f) => f.status === 'labs');
  const comingNext = FEATURES.filter((f) => f.status === 'next');

  return (
    <section
      id="blend-capabilities"
      className={clsx(blendStyles.band, blendStyles.faq)}
      aria-labelledby="blend-capabilities-title">
      <div className={blendStyles.legend}>
        <div className={blendStyles.legendSticky}>
          <p className={blendStyles.eyebrow}>Capabilities</p>
          <h2 id="blend-capabilities-title" className={clsx(blendStyles.title, blendStyles.tick)}>
            What’s <em>in</em> staple.
          </h2>
          <p className={blendStyles.legendText}>
            Everything staple ships with, grouped by how agents plan, execute and report back. Open any item for its
            guide.
          </p>
          <div className={styles.legendLink}>
            <Link to="/features" className={blendStyles.more}>
              All features and surfaces
              <span className={blendStyles.arrow} aria-hidden="true">
                →
              </span>
            </Link>
          </div>
        </div>
      </div>

      <div className={styles.body}>
        <div className={styles.pillarGrid}>
          {PILLARS.map((pillar) => {
            const rows = sortFeatures(shipped.filter((f) => f.pillar === pillar.id)).slice(0, LANDING_ITEMS_PER_PILLAR);
            return (
              <div key={pillar.id} className={styles.pillarCard}>
                <div className={styles.pillarHead}>
                  <div className={styles.pillarTitleRow}>
                    <span className={styles.pillarNum}>{pillar.num}</span>
                    <h3 className={styles.pillarName}>{pillar.name}</h3>
                  </div>
                  <p className={styles.pillarSub}>{pillar.subtitle}</p>
                </div>
                <ol className={styles.list}>
                  {rows.map((item, idx) => (
                    <li key={item.id} className={styles.row}>
                      <Link to={item.doc} className={styles.rowLink}>
                        <span className={styles.rowLeft}>
                          <span className={styles.rankIdx}>{idx + 1}.</span>
                          <span className={styles.rowName}>{item.name}</span>
                        </span>
                        <span className={styles.rowGuide} aria-hidden="true">
                          Guide →
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>

        <div className={styles.bandFoot}>
          <p className={styles.footNote}>
            <Link to="/docs/queue#speculative-work">Start speculative work</Link> on an agreed contract.
            Choose whether to <Link to="/docs/queue#file-overlaps">warn or hold pickup</Link> when files overlap.
            Follow <Link to="/docs/runs#run-a-milestone-across-workspaces">one milestone across workspaces</Link>.{' '}
            With <strong>{labs.length} features in Labs</strong>, you can{' '}
            <Link to="/docs/milestones#track-source-revisions">track source revisions</Link>,{' '}
            <Link to="/docs/milestones#review-watched-paths">review changes to watched paths</Link>,{' '}
            <Link to="/docs/queue#source-review-tasks">route reviews through Queue</Link> and file follow-ups.
            Re-verify checkpoints before running <Link to="/docs/milestones#coordination-flow-gates">flow gates</Link>.{' '}
            <strong>{comingNext.length} {comingNext.length === 1 ? 'addition' : 'additions'}</strong>{' '}
            {comingNext.length === 1 ? 'is' : 'are'} in progress.
          </p>
          <Link to="/features" className={styles.ctaBtn}>
            Explore the full feature matrix →
          </Link>
        </div>
      </div>
    </section>
  );
}
