export async function runWithRecoveryLock<T>(
  locks: Set<string>,
  mutationId: string,
  operation: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  if (locks.has(mutationId)) return { acquired: false };

  locks.add(mutationId);
  try {
    return { acquired: true, value: await operation() };
  } finally {
    locks.delete(mutationId);
  }
}
