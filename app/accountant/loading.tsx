/* The accountant area's layout works exactly like (dashboard)'s — async,
   cookies(), AppShell around the children — so the same boundary applies: the
   shell stays and only the content area shows the skeleton. See
   app/(dashboard)/loading.tsx. */
export default function AccountantLoading() {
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
