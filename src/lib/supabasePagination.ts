export const POSTGREST_PAGE_SIZE = 1000;

export async function fetchAllPages<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => Promise<{ data: T[] | null; error: unknown }>,
  options?: { pageSize?: number; maxPages?: number },
): Promise<{ data: T[]; error: unknown | null }> {
  const pageSize = Math.max(1, options?.pageSize ?? POSTGREST_PAGE_SIZE);
  const maxPages = Math.max(1, options?.maxPages ?? 25);
  const allRows: T[] = [];

  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);

    if (error) {
      return { data: allRows, error };
    }

    const rows = data ?? [];
    allRows.push(...rows);

    if (rows.length < pageSize) {
      break;
    }
  }

  return { data: allRows, error: null };
}
