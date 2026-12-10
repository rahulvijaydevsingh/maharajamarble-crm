import { describe, expect, it } from "vitest";
import {
  normalizeCanonicalActivityActorName,
  resolveCanonicalActivityActorName,
  sortLeadActivityNotes,
} from "@/lib/activityAttribution";

describe("canonical activity actor attribution", () => {
  it("rejects email addresses, matching email prefixes, UUIDs and generic placeholders", async () => {
    expect(normalizeCanonicalActivityActorName("nipuntantia@maharajamarble.com")).toBeNull();
    expect(normalizeCanonicalActivityActorName("3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBeNull();
    expect(normalizeCanonicalActivityActorName("System")).toBeNull();
    expect(normalizeCanonicalActivityActorName("Staff")).toBeNull();
    expect(normalizeCanonicalActivityActorName("Unknown")).toBeNull();
    expect(normalizeCanonicalActivityActorName(
      "nipuntantia",
      "nipuntantia@maharajamarble.com",
      { rejectEmailPrefix: true },
    )).toBeNull();

    await expect(resolveCanonicalActivityActorName({
      userId: "signed-in-user",
      userEmail: "nipuntantia@maharajamarble.com",
      explicitName: "nipuntantia",
      profileFullName: "Nipun Tantia",
    })).resolves.toBe("Nipun Tantia");
  });

  it("accepts authoritative one-word profile names while rejecting email-prefix explicit names", async () => {
    await expect(resolveCanonicalActivityActorName({
      userId: "single-name-user",
      userEmail: "meera@maharajacrm.com",
      profileFullName: "Meera",
    })).resolves.toBe("Meera");
    await expect(resolveCanonicalActivityActorName({
      userId: "explicit-prefix-user",
      userEmail: "nipuntantia@maharajamarble.com",
      explicitName: "nipuntantia",
      profileFullName: "Nipun Tantia",
    })).resolves.toBe("Nipun Tantia");
  });

  it("refuses an unattributable activity instead of writing a placeholder", async () => {
    await expect(resolveCanonicalActivityActorName({
      userId: null,
      userEmail: null,
      profileFullName: null,
    })).rejects.toThrow("A signed-in staff profile with a valid full name is required.");

    await expect(resolveCanonicalActivityActorName({
      userId: "   ",
      profileFullName: "System",
    })).rejects.toThrow("A signed-in staff profile with a valid full name is required.");
  });

  it("strips legacy role prefixes and accepts canonical full names", () => {
    expect(normalizeCanonicalActivityActorName("Admin - Nipun Tantia")).toBe("Nipun Tantia");
    expect(normalizeCanonicalActivityActorName("Field Agent - Mandeep Singh")).toBe("Mandeep Singh");
    expect(normalizeCanonicalActivityActorName("Mandeep Singh")).toBe("Mandeep Singh");
  });

  it("prefers explicit valid names and then the canonical profile full name", async () => {
    await expect(resolveCanonicalActivityActorName({
      userId: "signed-in-user",
      userEmail: "nipun@example.com",
      explicitName: "Mandeep Singh",
      profileFullName: "Nipun Tantia",
    })).resolves.toBe("Mandeep Singh");

    await expect(resolveCanonicalActivityActorName({
      userId: "another-user",
      profileFullName: "Nipun Tantia",
    })).resolves.toBe("Nipun Tantia");
  });
});

describe("lead activity note ordering", () => {
  it("sorts pinned notes first, then newest first", () => {
    const notes = [
      { id: "old", createdAt: "2026-12-01T10:00:00.000Z", metadata: { pinned: false } },
      { id: "new", createdAt: "2026-12-03T10:00:00.000Z", metadata: { pinned: false } },
      { id: "pinned-old", createdAt: "2026-11-30T10:00:00.000Z", metadata: { pinned: true } },
      { id: "pinned-new", createdAt: "2026-12-02T10:00:00.000Z", metadata: { pinned: true } },
    ];

    expect(sortLeadActivityNotes(notes).map((note) => note.id)).toEqual([
      "pinned-new",
      "pinned-old",
      "new",
      "old",
    ]);
  });
});
