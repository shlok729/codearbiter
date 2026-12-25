/** Stands in for a table while it is read. Not a table, so nothing counts its rows. */
export function TableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="border-line bg-panel space-y-3 rounded-xl border p-4">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton h-5" />
      ))}
    </div>
  );
}
