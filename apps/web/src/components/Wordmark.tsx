export function Wordmark({ sidebar = false }: { sidebar?: boolean }) {
  return (
    <span
      className={
        sidebar
          ? "flex items-center gap-2 lg:gap-2.5"
          : "flex items-center gap-2.5 text-base font-semibold tracking-tight"
      }
    >
      <img src="/PaperForge_favicon.png" alt="" width={38} height={38} className="shrink-0" />
      <span className={sidebar ? "ed-wide" : undefined}>PaperForge</span>
    </span>
  );
}
