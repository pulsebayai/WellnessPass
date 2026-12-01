// Shown inside the console shell (header and nav stay) while a console page loads (spec UX §2).
export default function ConsoleLoading() {
  return (
    <p role="status" aria-busy="true" className="text-muted">
      Loading…
    </p>
  );
}
