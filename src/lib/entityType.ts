export type CanonicalEntityType = "lead" | "customer" | "professional";

const ENTITY_TYPE_MAP: Record<string, CanonicalEntityType> = {
  lead: "lead",
  leads: "lead",
  customer: "customer",
  customers: "customer",
  professional: "professional",
  professionals: "professional",
};

const ENTITY_TYPE_VARIANTS: Record<CanonicalEntityType, string[]> = {
  lead: ["lead", "leads"],
  customer: ["customer", "customers"],
  professional: ["professional", "professionals"],
};

export function normalizeEntityType(
  raw: string | null | undefined,
): CanonicalEntityType | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  return ENTITY_TYPE_MAP[key] ?? null;
}

export function getEntityTypeVariants(canonical: CanonicalEntityType): string[] {
  return [...ENTITY_TYPE_VARIANTS[canonical]];
}

export function isEntityTypeMatch(
  raw: string | null | undefined,
  expected: CanonicalEntityType,
): boolean {
  return normalizeEntityType(raw) === expected;
}
