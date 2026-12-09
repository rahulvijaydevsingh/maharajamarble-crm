export interface SnoozedTaskReminderState {
  reminder?: boolean | null;
}

/**
 * Compatibility bridge for clients that can temporarily talk to the old
 * server-side snooze RPC. The bridge performs no extra write once SQL v2 has
 * atomically returned reminder=true.
 */
export async function runSnoozeReminderFallback(
  snoozedTask: SnoozedTaskReminderState | null | undefined,
  fallbackUpdate: () => Promise<void>,
): Promise<boolean> {
  if (snoozedTask?.reminder === true) return false;
  await fallbackUpdate();
  return true;
}
