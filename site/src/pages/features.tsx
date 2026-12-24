import {Fragment, useState, type ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import Button from '@site/src/components/Button';
import SerifFont from '@site/src/components/landing/parts/SerifFont';
import {
  ALL_SURFACES,
  FEATURES,
  PILLARS,
  featureTier,
  sortFeatures,
  type FeatureEntry,
  type Surface,
} from '@site/src/data/featureCatalog';
import styles from './features.module.css';

type StageFilter = 'available' | 'core' | 'labs' | 'next';

function StageBadge({item}: {item: FeatureEntry}): ReactNode {
  if (item.status === 'labs') {
    return <span className={clsx(styles.badge, styles.badgeLabs)}>Labs</span>;
  }
  if (item.status === 'next') {
    return <span className={clsx(styles.badge, styles.badgeNext)}>Coming next</span>;
  }
  if (featureTier(item.scores) === 'core') {
    return <span className={clsx(styles.badge, styles.badgeCore)}>Core</span>;
  }
  return <span className={clsx(styles.badge, styles.badgeShipped)}>Shipped</span>;
}

export default function FeaturesPage(): ReactNode {
  const [stageFilter, setStageFilter] = useState<StageFilter>('available');
  const [surfaceFilter, setSurfaceFilter] = useState<'all' | Surface>('all');

  const shipped = FEATURES.filter((f) => f.status === 'shipped');
  const core = shipped.filter((f) => featureTier(f.scores) === 'core');
  const labs = FEATURES.filter((f) => f.status === 'labs');
  const available = [...shipped, ...labs];
  const comingNext = sortFeatures(FEATURES.filter((f) => f.status === 'next'));

  const matchesSurface = (item: FeatureEntry): boolean =>
    surfaceFilter === 'all' || item.surfaces.includes(surfaceFilter);

  const visibleAvailable = available
    .filter((item) => {
      if (stageFilter === 'core') return item.status === 'shipped' && featureTier(item.scores) === 'core';
      if (stageFilter === 'labs') return item.status === 'labs';
      if (stageFilter === 'next') return false;
      return true;
    })
    .filter(matchesSurface);

  const visibleNext = comingNext.filter(matchesSurface);
  const showMainMatrix = stageFilter !== 'next';
  const showComingNext = stageFilter === 'available' || stageFilter === 'next';

  const pillarById = new Map(PILLARS.map((p) => [p.id, p]));

  const resetFilters = () => {
    setStageFilter('available');
    setSurfaceFilter('all');
  };

  return (
    <Layout
      title="Features"
      description="Every capability in staple across the CLI, MCP server, web UI and optional sync — from the core execution loop to Labs experiments and what is coming next.">
      <SerifFont />
      <main className={styles.page}>
        <div className={styles.sheet}>
          <header className={styles.header}>
            <div>
              <p className={styles.eyebrow}>Features</p>
              <h1 className={styles.title}>
                What’s <em>in</em> staple.
              </h1>
              <p className={styles.lead}>
                Every capability across the CLI, MCP server, web UI and optional sync — from the core execution loop to
                Labs experiments and what is coming next.
              </p>
            </div>
            <div className={styles.headerMeta} aria-label="Feature counts">
              <span className={styles.summaryStat}>
                <strong>{shipped.length}</strong> shipped
              </span>
              <span className={styles.summaryStat}>
                <strong>{labs.length}</strong> in Labs
              </span>
              <span className={styles.summaryStat}>
                <strong>{comingNext.length}</strong> coming next
              </span>
            </div>
          </header>

          <section className={styles.section} aria-label="Feature matrix">
            <div className={styles.controls}>
              <div className={styles.filterGroup} role="group" aria-label="Filter by availability">
                <span className={styles.filterLabel}>Show</span>
                {(
                  [
                    ['available', 'Shipped & Labs', available.length],
                    ['core', 'Core', core.length],
                    ['labs', 'Labs', labs.length],
                    ['next', 'Coming next', comingNext.length],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    className={styles.pill}
                    aria-pressed={stageFilter === id}
                    onClick={() => setStageFilter(id)}>
                    {label} <span className={styles.pillCount}>{count}</span>
                  </button>
                ))}
              </div>

              <div className={styles.filterGroup} role="group" aria-label="Filter by surface">
                <span className={styles.filterLabel}>Surface</span>
                <button
                  type="button"
                  className={styles.pill}
                  aria-pressed={surfaceFilter === 'all'}
                  onClick={() => setSurfaceFilter('all')}>
                  All
                </button>
                {ALL_SURFACES.map((surf) => (
                  <button
                    key={surf}
                    type="button"
                    className={styles.pill}
                    aria-pressed={surfaceFilter === surf}
                    onClick={() => setSurfaceFilter(surf)}>
                    {surf}
                  </button>
                ))}
              </div>
            </div>

            {showMainMatrix &&
              (visibleAvailable.length === 0 ? (
                <div className={styles.emptyState}>
                  <p>No features match this stage and surface combination.</p>
                  <button type="button" className={styles.pill} onClick={resetFilters}>
                    Reset filters
                  </button>
                </div>
              ) : (
                <>
                  {/* Desktop matrix table (>= 768px) */}
                  <div className={styles.desktopMatrix}>
                    <table className={styles.matrixTable}>
                      <thead>
                        <tr>
                          <th>Capability</th>
                          <th>Stage</th>
                          {ALL_SURFACES.map((surface) => (
                            <th key={surface} className={styles.dotCol}>
                              {surface}
                            </th>
                          ))}
                          <th>Guide</th>
                        </tr>
                      </thead>
                      <tbody>
                        {PILLARS.map((pillar) => {
                          const rows = sortFeatures(visibleAvailable.filter((f) => f.pillar === pillar.id));
                          if (rows.length === 0) return null;
                          return (
                            <Fragment key={pillar.id}>
                              <tr className={styles.groupRow}>
                                <td colSpan={7}>
                                  <div className={styles.groupHeading}>
                                    <span className={styles.groupNum}>{pillar.num}</span>
                                    <span className={styles.groupName}>{pillar.name}</span>
                                    <span className={styles.groupSub}>{pillar.subtitle}</span>
                                  </div>
                                </td>
                              </tr>
                              {rows.map((item) => (
                                <tr key={item.id} className={styles.dataRow}>
                                  <td>
                                    <Link to={item.doc} className={styles.cellTitle}>
                                      {item.name}
                                    </Link>
                                    <span className={styles.cellSub}>{item.summary}</span>
                                  </td>
                                  <td>
                                    <StageBadge item={item} />
                                  </td>
                                  {ALL_SURFACES.map((surface) => (
                                    <td key={surface} className={styles.dotCol}>
                                      {item.surfaces.includes(surface) ? (
                                        <span className={styles.dotYes} aria-label={`${surface} supported`}>
                                          ●
                                        </span>
                                      ) : (
                                        <span className={styles.dotNo} aria-label={`${surface} not applicable`}>
                                          ·
                                        </span>
                                      )}
                                    </td>
                                  ))}
                                  <td>
                                    <Link to={item.doc} className={styles.guideLink}>
                                      Read →
                                    </Link>
                                  </td>
                                </tr>
                              ))}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile stacked cards (< 768px) */}
                  <div className={styles.mobileList}>
                    {PILLARS.map((pillar) => {
                      const rows = sortFeatures(visibleAvailable.filter((f) => f.pillar === pillar.id));
                      if (rows.length === 0) return null;
                      return (
                        <div key={pillar.id} className={styles.mobileGroup}>
                          <div className={styles.mobileGroupHead}>
                            <div className={styles.groupHeading}>
                              <span className={styles.groupNum}>{pillar.num}</span>
                              <span className={styles.groupName}>{pillar.name}</span>
                            </div>
                            <span className={styles.groupSub}>{pillar.subtitle}</span>
                          </div>
                          <div className={styles.mobileCards}>
                            {rows.map((item) => (
                              <article key={item.id} className={styles.mobileCard}>
                                <div className={styles.mobileCardTop}>
                                  <h3 className={styles.mobileCardTitle}>{item.name}</h3>
                                  <StageBadge item={item} />
                                </div>
                                <p className={styles.mobileCardDesc}>{item.summary}</p>
                                <div className={styles.mobileCardFoot}>
                                  <span className={styles.surfGroup}>
                                    {item.surfaces.map((surface) => (
                                      <span key={surface} className={styles.surf}>
                                        {surface}
                                      </span>
                                    ))}
                                  </span>
                                  <Link to={item.doc} className={styles.guideLink}>
                                    {item.docLabel} →
                                  </Link>
                                </div>
                              </article>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              ))}
          </section>

          {showComingNext && (
            <section className={styles.section} aria-labelledby="features-next-title">
              <div className={styles.sectionHead}>
                <p className={styles.eyebrow}>Coming next</p>
                <h2 id="features-next-title" className={styles.sectionTitle}>
                  On the <em>horizon</em>.
                </h2>
                <p className={styles.sectionLead}>
                  Configure agent flows, retract mistaken output, write back to your tracker and host your own sync service.
                </p>
              </div>

              {visibleNext.length === 0 ? (
                <div className={styles.emptyState}>
                  <p>No upcoming capabilities match the selected surface.</p>
                  <button type="button" className={styles.pill} onClick={() => setSurfaceFilter('all')}>
                    Show all surfaces
                  </button>
                </div>
              ) : (
                <div className={styles.nextGrid}>
                  {visibleNext.map((item) => {
                    const pillar = pillarById.get(item.pillar);
                    return (
                      <article key={item.id} className={styles.nextCard}>
                        <div className={styles.nextCardTop}>
                          <span className={styles.nextPillar}>
                            {pillar ? `${pillar.num} · ${pillar.name}` : item.pillar}
                          </span>
                          <StageBadge item={item} />
                        </div>
                        <h3 className={styles.nextTitle}>{item.name}</h3>
                        <p className={styles.nextDesc}>{item.summary}</p>
                        <div className={styles.nextFoot}>
                          <span className={styles.surfGroup}>
                            {item.surfaces.map((surface) => (
                              <span key={surface} className={styles.surf}>
                                {surface}
                              </span>
                            ))}
                          </span>
                          <Link to={item.doc} className={styles.guideLink}>
                            Related guide →
                          </Link>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          <section className={styles.section}>
            <div className={styles.closing}>
              <p className={styles.closingText}>
                One SQLite file per repository. Try the walkthrough or set up your first workspace in a minute.
              </p>
              <div className={styles.closingActions}>
                <Button to="/demo" size="md">
                  Try Staple
                </Button>
                <Button to="/docs/getting-started" variant="secondary" size="md">
                  Get started
                </Button>
              </div>
            </div>
          </section>
        </div>
      </main>
    </Layout>
  );
}
