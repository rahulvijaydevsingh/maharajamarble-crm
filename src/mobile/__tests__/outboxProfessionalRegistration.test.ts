import { describe, expect, it, vi } from "vitest";
import { createLeadAndRegisterProfessionalLink } from "@/mobile/lib/outboxProfessionalRegistration";

describe("offline queued professional lead replay", () => {
  it("registers the professional association after addLead returns its new id", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-1" }));
    const registerProfessionalLink = vi.fn(async () => undefined);
    const onLinkFailure = vi.fn();

    const result = await createLeadAndRegisterProfessionalLink(
      { name: "A. Architect", designation: "architect" },
      { addLead, registerProfessionalLink, onLinkFailure },
    );

    expect(result).toEqual({ id: "lead-1" });
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).toHaveBeenCalledWith({ id: "lead-1" }, {
      name: "A. Architect",
      designation: "architect",
    });
    expect(onLinkFailure).not.toHaveBeenCalled();
  });

  it("does not repeat addLead or fail the replay when professional linking fails", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-2" }));
    const linkError = new Error("junction upsert rejected");
    const registerProfessionalLink = vi.fn(async () => { throw linkError; });
    const onLinkFailure = vi.fn();

    const result = await createLeadAndRegisterProfessionalLink(
      { name: "B. Architect", designation: "architect" },
      { addLead, registerProfessionalLink, onLinkFailure },
    );

    expect(result).toEqual({ id: "lead-2" });
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).toHaveBeenCalledTimes(1);
    expect(onLinkFailure).toHaveBeenCalledWith(linkError);
  });

  it("does not register a professional for a non-professional designation", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-3" }));
    const registerProfessionalLink = vi.fn(async () => undefined);

    await createLeadAndRegisterProfessionalLink(
      { name: "Owner", designation: "owner" },
      { addLead, registerProfessionalLink, onLinkFailure: vi.fn() },
    );

    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).not.toHaveBeenCalled();
  });
});
