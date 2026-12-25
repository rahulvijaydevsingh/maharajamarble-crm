// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LeadAttemptsPanel } from "./LeadAttemptsPanel";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@/lib/leadActionAttempts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/leadActionAttempts")>();
  return {
    ...actual,
    fetchLeadActionAttempts: fetchMock,
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

const sampleAttempt = {
  id: "attempt-1",
  lead_id: "lead-1",
  user_id: "actor-1",
  actor_name: "Amanpreet Singh",
  actor_role: "field_agent",
  attempt_key: "key-1",
  attempt_type: "site_visit" as const,
  entry_source: "duplicate_gate" as const,
  outcome: "gps_failed" as const,
  activity_type: "site_visit",
  blind_drop: true,
  matched_on: null,
  match_scope: null,
  gps_plus_code: "7JWV+2R",
  gps_accuracy_m: 22.4,
  failure_code: "permission_denied",
  failure_message: "Location permission is blocked.",
  activity_id: null,
  stage_events: [{ outcome: "gps_failed" as const, ts: "2026-12-24T18:30:00.000Z", code: "permission_denied", message: "Location permission is blocked." }],
  client_timestamp: "2026-12-24T18:30:00.000Z",
  created_at: "2026-12-24T18:30:00.000Z",
  updated_at: "2026-12-24T18:30:00.000Z",
};

describe("LeadAttemptsPanel", () => {
  it("lets an administrator or manager expand attempts and inspect the audit trail", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue([sampleAttempt]);
    render(<LeadAttemptsPanel leadId="lead-1" canViewAttempts />);
    expect(screen.getByRole("button", { name: "Attempts (0)" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Attempts (1)" })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Attempts (1)" }));
    expect(await screen.findByText("Amanpreet Singh")).toBeTruthy();
    expect(screen.getByText("GPS Failed")).toBeTruthy();
    expect(screen.getByText("Cross-owner")).toBeTruthy();
    expect(screen.getAllByText(/25 Dec 2026, 00:00 IST/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/7JWV\+2R/)).toBeTruthy();
    expect(screen.getAllByText(/Location permission is blocked\./).length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders no toggle and performs zero fetches for non-admin/non-manager roles", () => {
    const { container } = render(<LeadAttemptsPanel leadId="lead-1" canViewAttempts={false} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("button", { name: /Attempts/ })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
