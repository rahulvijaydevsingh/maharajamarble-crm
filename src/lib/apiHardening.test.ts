import { describe, expect, it } from "vitest";
import {
  ACTIVITY_CREATE_FIELDS,
  LEAD_MUTABLE_FIELDS,
  QUOTATION_MUTABLE_FIELDS,
  REMINDER_CREATE_FIELDS,
  REMINDER_UPDATE_FIELDS,
  TASK_MUTABLE_FIELDS,
  assertCanonicalStaffName,
  buildSafeIlikeOrFilter,
  buildStaffScopeOrFilter,
  isPrivilegedApiRole,
  isReadOnlyApiRole,
  isValidUuid,
  parseBearerToken,
  parsePagination,
  pickAllowedFields,
  sanitizeExternalActivityMetadata,
  toSafeApiError,
  validateLeadStatusTransition,
  validateQuotationStatusValue,
  validateReminderEntityType,
  validateTaskStatusValue,
} from "../../supabase/functions/_shared/apiHardening.ts";

describe("pickAllowedFields", () => {
  it.each([
    "created_by",
    "id",
    "deleted_at",
    "is_converted",
    "entity_type",
    "snooze_count",
    "whatsapp_opt_out",
    "__proto__",
    "constructor",
  ])("rejects protected field %s", (field) => {
    const body = JSON.parse('{"' + field + '":"attacker-value"}') as Record<string, unknown>;
    const result = pickAllowedFields(body, LEAD_MUTABLE_FIELDS);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.error.code).toBe("DISALLOWED_FIELDS");
      expect(result.error.rejected_fields).toContain(field);
    }
  });

  it.each([null, undefined, "text", 1, true, [], ["name"]])(
    "rejects non-object and array bodies",
    (body) => {
      const result = pickAllowedFields(body, LEAD_MUTABLE_FIELDS);
      expect(result.ok).toBe(false);
      if (result.ok === false) expect(result.error.code).toBe("INVALID_BODY");
    },
  );

  it("rejects an empty object by default", () => {
    const result = pickAllowedFields({}, LEAD_MUTABLE_FIELDS);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error.code).toBe("EMPTY_PAYLOAD");
  });

  it("accepts valid editable fields and copies only the allowlisted values", () => {
    const result = pickAllowedFields(
      { name: "Client", phone: "9876543210", notes: "Kitchen counter" },
      LEAD_MUTABLE_FIELDS,
    );
    expect(result).toEqual({
      ok: true,
      data: { name: "Client", phone: "9876543210", notes: "Kitchen counter" },
    });
  });

  it("keeps resource allowlists aligned to their verified table fields", () => {
    expect(TASK_MUTABLE_FIELDS.has("lead_id")).toBe(true);
    expect(TASK_MUTABLE_FIELDS.has("customer_id")).toBe(false);
    expect(REMINDER_CREATE_FIELDS.has("recurrence_end_date")).toBe(true);
    expect(REMINDER_CREATE_FIELDS.has("entity_name")).toBe(false);
    expect(REMINDER_UPDATE_FIELDS.has("snooze_until")).toBe(true);
    expect(QUOTATION_MUTABLE_FIELDS.has("freight_amount")).toBe(true);
    expect(QUOTATION_MUTABLE_FIELDS.has("lead_id")).toBe(false);
    expect(ACTIVITY_CREATE_FIELDS.has("user_name")).toBe(false);
    expect(ACTIVITY_CREATE_FIELDS.has("attachments")).toBe(false);
  });
});

describe("lead, task, reminder and quotation value guards", () => {
  it.each([
    "new",
    "contacted",
    "qualified",
    "in_progress",
    "quoted",
    "negotiation",
    "follow_up",
    "site_visit_scheduled",
    "site_visit_done",
    "lost",
  ])("accepts active/lost lead status %s", (status) => {
    expect(validateLeadStatusTransition(status)).toEqual({ ok: true, status });
  });

  it.each(["deleted", " Deleted ", "", " ", "unknown-status", null, 123])(
    "rejects invalid lead status %s",
    (status) => {
      const result = validateLeadStatusTransition(status);
      expect(result.ok).toBe(false);
      if (result.ok === false) expect(result.error.code).toBe("INVALID_LEAD_STATUS");
    },
  );

  it("rejects task status deleted and accepts ordinary task statuses", () => {
    expect(validateTaskStatusValue("Pending")).toEqual({ ok: true, status: "Pending" });
    expect(validateTaskStatusValue("deleted").ok).toBe(false);
    expect(validateTaskStatusValue(" ").ok).toBe(false);
  });

  it.each(["lead", "customer", "professional", "quotation"])(
    "accepts reminder entity type %s",
    (entityType) => {
      expect(validateReminderEntityType(entityType)).toEqual({
        ok: true,
        entityType,
      });
    },
  );

  it.each(["task", "tasks", "TASK", "unknown", "", null])(
    "rejects reminder entity type %s",
    (entityType) => {
      const result = validateReminderEntityType(entityType);
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(["TASK_REMINDER_FORBIDDEN", "INVALID_ENTITY_TYPE"]).toContain(result.error.code);
      }
    },
  );

  it("validates quotation status values", () => {
    expect(validateQuotationStatusValue("draft")).toEqual({ ok: true, status: "draft" });
    expect(validateQuotationStatusValue("approved")).toEqual({ ok: true, status: "approved" });
    expect(validateQuotationStatusValue("invalid").ok).toBe(false);
  });
});

describe("PostgREST filter construction", () => {
  it("quotes injection strings and neutralizes wildcard/control characters", () => {
    const search = 'foo),id.neq.0",\\bar%*\n';
    const filter = buildSafeIlikeOrFilter(["name", "phone"], search);
    expect(filter).not.toBeNull();
    expect(filter).toContain('name.ilike."%foo),id.neq.0\\",\\\\bar%"');
    expect(filter).toContain('phone.ilike."%foo),id.neq.0\\",\\\\bar%"');
    expect(filter).not.toContain("*");
    expect(filter).not.toContain("\n");
    expect(buildSafeIlikeOrFilter(["name"], " %*** \n ")).toBeNull();
    expect(buildSafeIlikeOrFilter(["name)"], "safe")).toBeNull();
  });

  it("safely quotes staff names containing quotes and backslashes", () => {
    const name = 'Nipun "N" \\ Tantia';
    expect(buildStaffScopeOrFilter(name)).toBe(
      'assigned_to.eq."Nipun \\"N\\" \\\\ Tantia",created_by.eq."Nipun \\"N\\" \\\\ Tantia"',
    );
  });
});

describe("canonical attribution and metadata sanitization", () => {
  it.each([
    "admin",
    "API",
    "Staff",
    "Unknown",
    "System",
    "Automation",
    "a.person@example.com",
    "123e4567-e89b-12d3-a456-426614174000",
    "",
    " ",
  ])("rejects non-canonical name %s", (name) => {
    expect(assertCanonicalStaffName(name)).toBeNull();
  });

  it("accepts and trims a canonical human full name", () => {
    expect(assertCanonicalStaffName(" Nipun Tantia ")).toBe("Nipun Tantia");
  });

  it("strips visit-spoofing and prototype keys and forces public_api source", () => {
    const input = JSON.parse(
      '{"visit_source":"mobile","location_audit":{"audit_flagged":true},"watermark_applied":true,"__proto__":{"polluted":true},"source":"client"}',
    );
    const result = sanitizeExternalActivityMetadata(input);
    expect(result).toEqual({ source: "public_api" });
    expect(Object.prototype.hasOwnProperty.call(result, "__proto__")).toBe(false);
  });
});

describe("authentication and pagination helpers", () => {
  it("parses only a well-formed bounded Bearer token", () => {
    expect(parseBearerToken("Bearer abcdefghijklmnop123")).toBe("abcdefghijklmnop123");
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken("Basic abcdefghijklmnop")).toBeNull();
    expect(parseBearerToken("Bearer short")).toBeNull();
    expect(parseBearerToken("Bearer token with spaces")).toBeNull();
  });

  it("validates UUID path values", () => {
    expect(isValidUuid("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    expect(isValidUuid(null)).toBe(false);
  });

  it("clamps page limits to 1..100 and negative offsets to zero", () => {
    expect(parsePagination(new URL("https://example.test/?limit=0&offset=-5"))).toEqual({
      limit: 1,
      offset: 0,
    });
    expect(parsePagination(new URL("https://example.test/?limit=999&offset=7"))).toEqual({
      limit: 100,
      offset: 7,
    });
    expect(parsePagination(new URL("https://example.test/"))).toEqual({
      limit: 50,
      offset: 0,
    });
  });

  it("recognizes privileged and read-only API roles", () => {
    expect(isPrivilegedApiRole("admin")).toBe(true);
    expect(isPrivilegedApiRole("SUPER_ADMIN")).toBe(true);
    expect(isPrivilegedApiRole("sales")).toBe(false);
    expect(isReadOnlyApiRole("sales_viewer")).toBe(true);
    expect(isReadOnlyApiRole("manager")).toBe(false);
  });
});

describe("toSafeApiError", () => {
  it("maps a duplicate lead phone to a conflict", () => {
    expect(toSafeApiError({
      code: "23505",
      message: "duplicate key value violates unique constraint uq_leads_active_phone",
    })).toEqual({
      status: 409,
      code: "DUPLICATE_ACTIVE_LEAD_PHONE",
      message: "An active lead with this phone number already exists.",
    });
  });

  it.each([
    ["22P02", 400],
    ["23503", 400],
    ["PGRST116", 404],
  ])("maps database code %s to status %s", (code, status) => {
    expect(toSafeApiError({ code, message: "raw SQL and table names must not leak" }).status).toBe(status);
  });

  it("never exposes raw SQL, table names or database messages on an unknown failure", () => {
    const result = toSafeApiError({
      code: "XX000",
      message: "SELECT * FROM public.api_keys WHERE secret = 'sensitive'",
      details: "constraint public.api_keys_secret leaked",
    });
    expect(result).toEqual({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    });
    expect(JSON.stringify(result)).not.toContain("api_keys");
    expect(JSON.stringify(result)).not.toContain("SELECT");
  });
});
