export interface TodoTimestampRow {
  id: string;
  updated_at: string | null;
}

function timestampValue(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/** Rejects stale fetch/realtime rows while a mutation is active or newer data is known. */
export function shouldApplyIncomingTodoItem<T extends TodoTimestampRow>(
  current: T | undefined,
  incoming: T,
  isInFlight: boolean,
  lastConfirmedAt?: number,
): boolean {
  if (isInFlight) return false;
  const incomingAt = timestampValue(incoming.updated_at);
  if (lastConfirmedAt !== undefined && incomingAt < lastConfirmedAt) return false;
  if (current && incomingAt < timestampValue(current.updated_at)) return false;
  return true;
}

/** A star write must never include attribution columns. */
export function getTodoStarUpdatePayload(nextStarred: boolean): { is_starred: boolean } {
  return { is_starred: nextStarred };
}

/** Prevents a second star toggle for the same row while its write is pending. */
export function shouldStartTodoStarMutation(
  id: string,
  inFlight: ReadonlySet<string>,
): boolean {
  return !inFlight.has(id);
}

/** Rolls back only the star field, retaining any unrelated concurrent item fields. */
export function rollbackTodoStarState<T extends { id: string; is_starred: boolean }>(
  items: readonly T[],
  id: string,
  previousStarred: boolean,
): T[] {
  return items.map((item) =>
    item.id === id ? { ...item, is_starred: previousStarred } : item,
  );
}


export interface TodoStarRow extends TodoTimestampRow {
  is_starred: boolean;
}

/**
 * Executes one optimistic star mutation with a per-item in-flight gate,
 * explicit persistence callback, timestamp confirmation, and targeted rollback.
 */
export async function executeTodoStarMutation<T extends TodoStarRow>(params: {
  id: string;
  targetStarred?: boolean;
  items: readonly T[];
  inFlight: Set<string>;
  commitItems: (updater: (current: T[]) => T[]) => void;
  persist: (nextStarred: boolean) => Promise<T | null>;
  recordConfirmed: (id: string, updatedAt: string | null) => void;
  onError: (error: unknown) => void;
}): Promise<T | undefined> {
  const {
    id,
    targetStarred,
    items,
    inFlight,
    commitItems,
    persist,
    recordConfirmed,
    onError,
  } = params;

  if (!shouldStartTodoStarMutation(id, inFlight)) return undefined;
  const current = items.find((item) => item.id === id);
  if (!current) return undefined;

  const previousStarred = current.is_starred;
  const nextStarred = typeof targetStarred === 'boolean'
    ? targetStarred
    : !previousStarred;
  if (nextStarred === previousStarred) return undefined;

  inFlight.add(id);
  commitItems((currentItems) =>
    currentItems.map((item) => item.id === id
      ? { ...item, is_starred: nextStarred }
      : item),
  );

  try {
    const confirmed = await persist(nextStarred);
    if (!confirmed) {
      throw new Error('The item was not updated. Refresh and try again.');
    }
    recordConfirmed(id, confirmed.updated_at);
    commitItems((currentItems) =>
      currentItems.map((item) => item.id === id ? { ...item, ...confirmed } : item),
    );
    return confirmed;
  } catch (error) {
    commitItems((currentItems) =>
      rollbackTodoStarState(currentItems, id, previousStarred),
    );
    onError(error);
    throw error;
  } finally {
    inFlight.delete(id);
  }
}
