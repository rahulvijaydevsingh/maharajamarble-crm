import { describe, expect, it, vi } from "vitest";
import {
  createLeadAndRegisterProfessionalLink,
  getOutboxProfessionalContacts,
  registerProfessionalLinksForLead,
} from "@/mobile/lib/outboxProfessionalRegistration";

describe("offline professional contact extraction", () => {
  it("includes the primary professional and professional Additional Contacts", () => {
    expect(getOutboxProfessionalContacts({
      name: "Primary Builder",
      phone: "9876543210",
      designation: "builder",
      additional_contacts: [
        { name: "Architect A", phone: "9876543211", designation: "architect", isProfessional: true },
        { name: "Owner B", phone: "9876543212", designation: "owner", isProfessional: false },
        { name: "Architect C", phone: "9876543213", designation: "architect" },
      ],
    })).toEqual([
      {
        professionalId: null,
        name: "Primary Builder",
        phone: "9876543210",
        alternatePhone: null,
        email: null,
        firmName: null,
        designation: "builder",
        isPrimaryContact: true,
      },
      {
        professionalId: null,
        name: "Architect A",
        phone: "9876543211",
        alternatePhone: null,
        email: null,
        firmName: null,
        designation: "architect",
        isPrimaryContact: false,
      },
      {
        professionalId: null,
        name: "Architect C",
        phone: "9876543213",
        alternatePhone: null,
        email: null,
        firmName: null,
        designation: "architect",
        isPrimaryContact: false,
      },
    ]);
  });

  it("keeps the primary-contact flag when the same phone appears in Additional Contacts", () => {
    const contacts = getOutboxProfessionalContacts({
      name: "Architect A",
      phone: "9876543210",
      designation: "architect",
      additional_contacts: [
        { name: "Architect A", phone: "+91 98765 43210", designation: "architect" },
      ],
    });
    expect(contacts).toHaveLength(1);
    expect(contacts[0].isPrimaryContact).toBe(true);
  });
});

describe("offline queued professional lead replay", () => {
  it("registers associations after addLead returns its new id", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-1" }));
    const registerProfessionalLink = vi.fn(async () => undefined);
    const onLinkFailure = vi.fn();
    const payload = {
      name: "A. Architect",
      designation: "architect",
      additional_contacts: [{ name: "A. Designer", phone: "9876543211", designation: "interior_designer" }],
    };

    const result = await createLeadAndRegisterProfessionalLink(payload, {
      addLead,
      registerProfessionalLink,
      onLinkFailure,
    });

    expect(result).toEqual({ id: "lead-1" });
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).toHaveBeenCalledWith({ id: "lead-1" }, payload);
    expect(onLinkFailure).not.toHaveBeenCalled();
  });

  it("does not repeat addLead or fail the replay when professional linking fails", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-2" }));
    const linkError = new Error("junction upsert rejected");
    const registerProfessionalLink = vi.fn(async () => { throw linkError; });
    const onLinkFailure = vi.fn();

    const result = await createLeadAndRegisterProfessionalLink(
      { name: "B. Architect", designation: "architect", phone: "9876543210" },
      { addLead, registerProfessionalLink, onLinkFailure },
    );

    expect(result).toEqual({ id: "lead-2" });
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).toHaveBeenCalledTimes(1);
    expect(onLinkFailure).toHaveBeenCalledWith(linkError, { id: "lead-2" }, {
      name: "B. Architect",
      designation: "architect",
      phone: "9876543210",
    });
  });

  it("repairs professional links for a recovered lead without calling addLead again", async () => {
    const recoveredLead = { id: "lead-recovered" };
    const registerProfessionalLink = vi.fn(async () => undefined);
    const onLinkFailure = vi.fn();

    await registerProfessionalLinksForLead(
      recoveredLead,
      { name: "Recovered Architect", designation: "architect", phone: "9876543210" },
      { registerProfessionalLink, onLinkFailure },
    );

    expect(registerProfessionalLink).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).toHaveBeenCalledWith(recoveredLead, {
      name: "Recovered Architect",
      designation: "architect",
      phone: "9876543210",
    });
    expect(onLinkFailure).not.toHaveBeenCalled();
  });

  it("does not register a professional without a valid 10-digit phone", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-no-phone" }));
    const registerProfessionalLink = vi.fn(async () => undefined);
    const payload = { name: "No Phone Architect", designation: "architect", phone: "" };

    await createLeadAndRegisterProfessionalLink(payload, {
      addLead,
      registerProfessionalLink,
      onLinkFailure: vi.fn(),
    });

    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).not.toHaveBeenCalled();
  });

  it("does not start professional registration for an ordinary owner lead", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-3" }));
    const registerProfessionalLink = vi.fn(async () => undefined);

    await createLeadAndRegisterProfessionalLink(
      { name: "Owner", designation: "owner", additional_contacts: [] },
      { addLead, registerProfessionalLink, onLinkFailure: vi.fn() },
    );

    expect(addLead).toHaveBeenCalledTimes(1);
    expect(registerProfessionalLink).not.toHaveBeenCalled();
  });

  it("attempts a structured referrer even when the lead and contacts are not professionals", async () => {
    const addLead = vi.fn(async () => ({ id: "lead-4" }));
    const registerProfessionalLink = vi.fn(async () => undefined);
    const payload = { name: "Owner", designation: "owner", referred_by: { id: "professional-1" } };

    await createLeadAndRegisterProfessionalLink(payload, {
      addLead,
      registerProfessionalLink,
      onLinkFailure: vi.fn(),
    });

    expect(registerProfessionalLink).toHaveBeenCalledTimes(1);
  });
});
