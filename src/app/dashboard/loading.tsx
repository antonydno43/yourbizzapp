export default function DashboardLoading() {
  return (
    <div className="mx-auto max-w-7xl animate-pulse space-y-6" aria-label="Loading">
      <div className="h-9 w-64 rounded-xl bg-slate-200" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-28 rounded-2xl bg-white shadow-sm" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="h-64 rounded-2xl bg-white shadow-sm lg:col-span-3" />
        <div className="h-64 rounded-2xl bg-white shadow-sm lg:col-span-2" />
      </div>
    </div>
  );
}
