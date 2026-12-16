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
  getIstDateString,
  getIstDayBoundsIso,
  isValidIsoDateOrTimestamp,
  parseStrictPositiveInt,
  toSafeApiError,
  validateExternalActivityType,
  validateLeadStatusTransition,
  validateQuotationStatusValue,
  validateReminderEntityType,
  validateTaskStatusValue,
  validateTaskPriorityValue,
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
    expect(ACTIVITY_CREATE_FIELDS.has("activity_timestamp")).toBe(false);
  });
});

describe("lead, task, reminder and quotation value guards", () => {
  it.each(["new", "in-progress", "quoted"])("accepts editable lead status %s", (status) => {
    expect(validateLeadStatusTransition(status)).toEqual({ ok: true, status });
  });
  it.each(["won", "pending_lost", "lost"])("requires the CRM workflow for %s", (status) => {
    const result = validateLeadStatusTransition(status);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error).toMatchObject({ status: 422, code: "USE_CRM_WORKFLOW" });
  });
  it.each(["deleted", "Deleted", "contacted", "qualified", "in_progress", "on-hold", "", " ", "unknown-status", null, 123])(
    "rejects non-editable lead status %s",
    (status) => {
      const result = validateLeadStatusTransition(status);
      expect(result.ok).toBe(false);
      if (result.ok === false) expect(result.error).toMatchObject({ status: 400, code: "INVALID_LEAD_STATUS" });
    },
  );

  it.each([
    ["pending", "Pending"], ["PENDING", "Pending"],
    ["in_progress", "In Progress"], ["in progress", "In Progress"],
    ["in-progress", "In Progress"], ["completed", "Completed"],
    ["cancelled", "Cancelled"], ["canceled", "Cancelled"],
  ])("normalizes task status %s to %s", (input, expected) => {
    expect(validateTaskStatusValue(input)).toEqual({ ok: true, status: expected });
  });
  it.each(["deleted", "Deleted", "unknown", "", " ", null, 123])("rejects invalid task status %s", (status) => {
    const result = validateTaskStatusValue(status);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error.code).toBe("INVALID_TASK_STATUS");
  });

  it.each([
    ["low", "Low"],
    ["MEDIUM", "Medium"],
    ["high", "High"],
    ["urgent", "Urgent"],
  ])("normalizes task priority %s to %s", (input, expected) => {
    expect(validateTaskPriorityValue(input)).toEqual({ ok: true, priority: expected });
  });
  it.each(["", " ", "critical", "p1", null, 123])("rejects invalid task priority %s", (priority) => {
    const result = validateTaskPriorityValue(priority);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error).toMatchObject({ status: 400, code: "INVALID_TASK_PRIORITY" });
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

  it.each(["draft", "sent", "viewed", "accepted", "rejected", "expired"])("accepts quotation status %s", (status) => {
    expect(validateQuotationStatusValue(status)).toEqual({ ok: true, status });
  });
  it.each(["approved", "revised", "invalid", ""])("rejects unsupported quotation status %s", (status) => {
    const result = validateQuotationStatusValue(status);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error.code).toBe("INVALID_QUOTATION_STATUS");
  });
});

describe("external activity types", () => {
  it.each(["call", "note", "meeting"])("accepts activity type %s", (activityType) => {
    expect(validateExternalActivityType(activityType)).toEqual({ ok: true, activityType });
  });
  it.each(["site_visit", " SITE_VISIT "])("rejects external site visit %s", (activityType) => {
    const result = validateExternalActivityType(activityType);
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.error.code).toBe("SITE_VISIT_FORBIDDEN");
  });
});

describe("IST dates and strict query values", () => {
  it("calculates the IST midnight rollover", () => {
    const before = new Date("2026-12-15T18:29:59Z");
    expect(getIstDateString(before)).toBe("2026-12-15");
    expect(getIstDayBoundsIso(before)).toEqual({
      date: "2026-12-15", startIso: "2026-12-15T00:00:00+05:30", endIso: "2026-12-16T00:00:00+05:30",
    });
    const at = new Date("2026-12-15T18:30:00Z");
    expect(getIstDateString(at)).toBe("2026-12-16");
    expect(getIstDayBoundsIso(at)).toEqual({
      date: "2026-12-16", startIso: "2026-12-16T00:00:00+05:30", endIso: "2026-12-17T00:00:00+05:30",
    });
  });
  it("calculates the IST year rollover", () => {
    const value = new Date("2026-12-31T19:00:00Z");
    expect(getIstDateString(value)).toBe("2027-01-01");
    expect(getIstDayBoundsIso(value)).toEqual({
      date: "2027-01-01", startIso: "2027-01-01T00:00:00+05:30", endIso: "2027-01-02T00:00:00+05:30",
    });
  });
  it("accepts ISO dates/timestamps and rejects malformed dates", () => {
    expect(isValidIsoDateOrTimestamp("2026-12-15")).toBe(true);
    expect(isValidIsoDateOrTimestamp("2026-12-15T10:30:00+05:30")).toBe(true);
    expect(isValidIsoDateOrTimestamp("abc")).toBe(false);
    expect(isValidIsoDateOrTimestamp("2026-02-30")).toBe(false);
  });
  it("parses strict positive integer values", () => {
    expect(parseStrictPositiveInt("3")).toBe(3);
    for (const value of ["abc", "1abc", "0", "6"]) expect(parseStrictPositiveInt(value, 1, 5)).toBeNull();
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
    ["22P02", 400, "INVALID_INPUT"], ["22007", 400, "INVALID_INPUT"],
    ["22008", 400, "INVALID_INPUT"], ["22003", 400, "INVALID_INPUT"],
    ["42501", 403, "FORBIDDEN"],
    ["23503", 400, "INVALID_REFERENCE"], ["PGRST116", 404, "NOT_FOUND"],
  ])("maps database code %s safely", (code, status, safeCode) => {
    expect(toSafeApiError({ code, message: "raw SQL and table names must not leak" })).toMatchObject({ status, code: safeCode });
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
