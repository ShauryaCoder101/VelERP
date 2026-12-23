/* Shown while a dashboard page's own server render is in flight.
 *
 * Next puts this inside (dashboard)/layout.tsx's Suspense boundary, so the
 * sidebar and topbar the layout renders stay on screen and only the content
 * area swaps — which is the point: the layout awaits cookies() and the session
 * lookup, but on a click between menu items the layout is already resolved and
 * shared, so the skeleton paints immediately instead of the whole page sitting
 * frozen until the server answers.
 *
 * Deliberately shapeless: every page under here starts with a heading bar and a
 * panel, so this reads as "that page, loading" rather than as a wrong guess. */
export default function DashboardLoading() {
  return (
    <>
      <section className="page-header">
        <div>
          <div className="skeleton skeleton-heading" />
          <div className="skeleton skeleton-subtext" />
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <div className="skeleton skeleton-panel-header" style={{ marginBottom: 0 }} />
        </div>
        <div className="panel-body">
          {[0, 1, 2, 3, 4].map((row) => (
            <div className="skeleton-table-row" key={row}>
              <span><div className="skeleton skeleton-cell skeleton-cell-wide" /></span>
              <span><div className="skeleton skeleton-cell skeleton-cell-medium" /></span>
              <span><div className="skeleton skeleton-cell skeleton-cell-medium" /></span>
              <span><div className="skeleton skeleton-cell skeleton-cell-short" /></span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
