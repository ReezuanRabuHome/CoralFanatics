/** True only for a postgres URL whose database name (the path, not the query) ends in "_test". */
export function isTestDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return /^postgres(ql)?:$/.test(u.protocol) && /_test$/.test(decodeURIComponent(u.pathname.replace(/^\//, "")));
  } catch {
    return false;
  }
}
