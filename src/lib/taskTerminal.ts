export function isCancelledTaskStatus(status: string | null | undefined): boolean {
  return (status ?? "").trim().toLowerCase() === "cancelled";
}

export function isCompletedTaskStatus(status: string | null | undefined): boolean {
  return (status ?? "").trim().toLowerCase() === "completed";
}

export function isTerminalTaskStatus(status: string | null | undefined): boolean {
  return (
    isCancelledTaskStatus(status) ||
    isCompletedTaskStatus(status) ||
    (status ?? "").trim().toLowerCase() === "suspended"
  );
}
