export function resolveReturnPath(state: unknown): string {
  if (!state || typeof state !== "object" || !("from" in state)) return "/";
  const { from } = state;
  if (!from || typeof from !== "object" || !("pathname" in from)) return "/";
  const { pathname } = from;
  const search = "search" in from ? from.search : "";
  const hash = "hash" in from ? from.hash : "";
  if (
    typeof pathname !== "string" ||
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    /[?#]/.test(pathname) ||
    typeof search !== "string" ||
    (search && !search.startsWith("?")) ||
    typeof hash !== "string" ||
    (hash && !hash.startsWith("#"))
  )
    return "/";

  const path = pathname + search + hash;
  if (/[\\\r\n\t]/.test(path)) return "/";
  try {
    const decoded = decodeURIComponent(pathname);
    if (
      decoded.startsWith("//") ||
      decoded.includes("\\") ||
      /(^|\/)\.{1,2}(\/|$)/.test(decoded) ||
      /^\/(login|register)\/*$/i.test(decoded)
    )
      return "/";
  } catch {
    return "/";
  }
  return path;
}
