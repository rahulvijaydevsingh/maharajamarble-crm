// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CrmShareMessageCard } from "@/components/shared/CrmShareMessageCard";

const shareCrmEntitiesMock = vi.fn();
const toastMock = vi.fn();

vi.mock("@/lib/crmShare", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crmShare")>();
  return { ...actual, shareCrmEntities: (...args: unknown[]) => shareCrmEntitiesMock(...args) };
});
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));
vi.mock("@/hooks/useActiveStaff", () => ({
  useActiveStaff: () => ({
    staffMembers: [
      { id: "me", name: "Me", email: "me@example.com", phone: null, role: "sales_user" },
      { id: "u1", name: "Riya Shah", email: "riya@example.com", phone: null, role: "sales_user" },
      { id: "u2", name: "Amit Patil", email: "amit@example.com", phone: null, role: "manager" },
      { id: "viewer", name: "Viewer Only", email: "viewer@example.com", phone: null, role: "sales_viewer" },
    ],
    loading: false,
  }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "me" } }),
}));

import { ShareCrmDialog } from "@/components/shared/ShareCrmDialog";

beforeEach(() => {
  shareCrmEntitiesMock.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CrmShareMessageCard", () => {
  it("renders urgent badge, note and clickable lead/task rows", () => {
    const onOpenItem = vi.fn();
    render(
      <CrmShareMessageCard
        metadata={{
          kind: "crm_share",
          entity_type: "lead",
          is_urgent: true,
          note: "Call before 4 PM",
          access_granted: true,
          expires_at: "2026-12-31T08:30:00.000Z",
          shared_by_name: "Riya Shah",
          items: [
            { entity_type: "lead", entity_id: "lead-1", label: "Aarav Mehta", access_granted: true, expires_at: "2026-12-31T08:30:00.000Z" },
            { entity_type: "task", entity_id: "task-1", label: "Site visit", access_granted: false, expires_at: null },
          ],
        }}
        onOpenItem={onOpenItem}
      />,
    );

    expect(screen.getByText("Special Attention")).toBeTruthy();
    expect(screen.getByText("Call before 4 PM")).toBeTruthy();
    expect(screen.getByText(/Shared by Riya Shah/)).toBeTruthy();
    const leadButton = screen.getByRole("button", { name: /Aarav Mehta/ });
    expect(leadButton.className).toContain("min-h-[44px]");
    fireEvent.click(leadButton);
    expect(onOpenItem).toHaveBeenCalledWith(expect.objectContaining({ entityType: "lead", entityId: "lead-1" }));
    fireEvent.click(screen.getByRole("button", { name: /Site visit/ }));
    expect(onOpenItem).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityId: "task-1" }));
  });

  it("renders nothing for legacy or malformed metadata", () => {
    const { container } = render(
      <CrmShareMessageCard metadata={{ kind: "other" }} onOpenItem={() => undefined} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("ShareCrmDialog", () => {
  it("lets non-granters share with Special Attention and disables access grants", async () => {
    shareCrmEntitiesMock.mockResolvedValue({
      success: true,
      entityType: "lead",
      sharedEntityCount: 1,
      recipientCount: 1,
      skippedRecipientCount: 0,
      skippedRecipientIds: [],
      accessGrantsSkipped: 0,
      entityShareCount: 1,
      messageCount: 1,
      notificationCount: 1,
    });
    const onShared = vi.fn();
    render(
      <ShareCrmDialog
        open
        onOpenChange={() => undefined}
        entityType="lead"
        items={[{ id: "lead-1", label: "Aarav Mehta" }]}
        canGrantAccess={false}
        onShared={onShared}
      />,
    );

    expect(screen.getByText("SHARE LEAD")).toBeTruthy();
    expect(screen.queryByLabelText("Select Viewer Only")).toBeNull();
    expect(screen.queryByLabelText("Select Me")).toBeNull();
    const hoursButton = screen.getByRole("button", { name: "24 hours" }) as HTMLButtonElement;
    expect(hoursButton.disabled).toBe(true);

    const urgentButton = screen.getByRole("button", { name: /Special Attention/ });
    fireEvent.click(urgentButton);
    expect(urgentButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("Select Riya Shah"));
    fireEvent.change(screen.getByLabelText(/Note \(optional\)/i), { target: { value: "  Please call today " } });
    fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));

    await waitFor(() => expect(shareCrmEntitiesMock).toHaveBeenCalledTimes(1));
    expect(shareCrmEntitiesMock).toHaveBeenCalledWith({
      entityType: "lead",
      entityIds: ["lead-1"],
      recipientUserIds: ["u1"],
      note: "  Please call today ",
      isUrgent: true,
      preset: "notify_only",
      customDateIst: "",
      customTimeIst: "14:00",
    });
    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalled();
  });

  it("enables timed access for granters and submits a bulk share once", async () => {
    shareCrmEntitiesMock.mockResolvedValue({
      success: true,
      entityType: "task",
      sharedEntityCount: 2,
      recipientCount: 1,
      skippedRecipientCount: 1,
      skippedRecipientIds: ["u9"],
      accessGrantsSkipped: 0,
      entityShareCount: 2,
      messageCount: 1,
      notificationCount: 1,
    });
    render(
      <ShareCrmDialog
        open
        onOpenChange={() => undefined}
        entityType="task"
        items={[
          { id: "task-1", label: "Site visit" },
          { id: "task-2", label: "Follow up quote" },
        ]}
        canGrantAccess
      />,
    );

    expect(screen.getByText("BULK SHARE")).toBeTruthy();
    const hoursButton = screen.getByRole("button", { name: "24 hours" }) as HTMLButtonElement;
    expect(hoursButton.disabled).toBe(false);
    fireEvent.click(hoursButton);
    fireEvent.click(screen.getByLabelText("Select Amit Patil"));
    fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));

    await waitFor(() => expect(shareCrmEntitiesMock).toHaveBeenCalledTimes(1));
    expect(shareCrmEntitiesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "task",
        entityIds: ["task-1", "task-2"],
        recipientUserIds: ["u2"],
        isUrgent: false,
        preset: "24h",
      }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining("1 recipient skipped") }),
      ),
    );
  });

  it("fails closed and stays open when the share RPC reports failure", async () => {
    shareCrmEntitiesMock.mockResolvedValue({
      success: false,
      entityType: "lead",
      sharedEntityCount: 0,
      recipientCount: 0,
      skippedRecipientCount: 0,
      skippedRecipientIds: [],
      accessGrantsSkipped: 0,
      entityShareCount: 0,
      messageCount: 0,
      notificationCount: 0,
    });
    const onShared = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ShareCrmDialog
        open
        onOpenChange={onOpenChange}
        entityType="lead"
        items={[{ id: "lead-1", label: "Aarav Mehta" }]}
        canGrantAccess={false}
        onShared={onShared}
      />,
    );
    fireEvent.click(screen.getByLabelText("Select Riya Shah"));
    fireEvent.click(screen.getByRole("button", { name: /^Share$/ }));

    await waitFor(() => expect(shareCrmEntitiesMock).toHaveBeenCalledTimes(1));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not complete share. Please try again.");
    expect(screen.getByText("SHARE LEAD")).toBeTruthy();
    expect(onShared).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("blocks submission without recipients", () => {
    render(
      <ShareCrmDialog
        open
        onOpenChange={() => undefined}
        entityType="lead"
        items={[{ id: "lead-1", label: "Aarav Mehta" }]}
        canGrantAccess={false}
      />,
    );
    const shareButton = screen.getByRole("button", { name: /^Share$/ }) as HTMLButtonElement;
    expect(shareButton.disabled).toBe(true);
    expect(shareCrmEntitiesMock).not.toHaveBeenCalled();
  });
});
