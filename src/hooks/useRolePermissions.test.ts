import { describe, expect, it } from "vitest";
import { availablePermissions } from "@/components/settings/RoleManagementPanel";
import {
  ALL_ROLE_PERMISSIONS,
  defaultCustomRolePermissions,
  systemRolePermissions,
} from "@/hooks/useRolePermissions";

describe("role permission catalogue", () => {
  it("exposes exactly 33 permission keys in the Role Management panel", () => {
    expect(ALL_ROLE_PERMISSIONS).toHaveLength(33);
    expect(availablePermissions.map((permission) => permission.id)).toEqual(ALL_ROLE_PERMISSIONS);
    expect(availablePermissions.some((permission) => permission.id === "professionals.bulk_actions")).toBe(true);
  });

  it("keeps professionals.bulk_actions in the manager fallback without adding unchecked permissions", () => {
    expect(defaultCustomRolePermissions.manager).toContain("professionals.bulk_actions");
    expect(defaultCustomRolePermissions.manager).toContain("leads.export");
    expect(defaultCustomRolePermissions.manager).toContain("customers.bulk_actions");
    expect(defaultCustomRolePermissions.manager).toHaveLength(17);
  });

  it("includes professionals.bulk_actions for fixed administrator roles", () => {
    expect(systemRolePermissions.admin).toContain("professionals.bulk_actions");
    expect(systemRolePermissions.super_admin).toContain("professionals.bulk_actions");
  });
});
