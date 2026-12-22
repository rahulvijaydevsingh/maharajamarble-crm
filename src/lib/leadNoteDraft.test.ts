import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLeadNoteDraft,
  restoreLeadNoteDraft,
  saveLeadNoteDraft,
} from "./leadNoteDraft";

function createSessionStorageMock(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(String(key), String(value));
    },
  } as Storage;
}

describe("lead note draft storage", () => {
  beforeEach(() => {
    vi.stubGlobal("sessionStorage", createSessionStorageMock());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves and restores a draft for the requested lead", () => {
    expect(saveLeadNoteDraft("lead-a", "Call after the site visit")).toBe(true);
    expect(restoreLeadNoteDraft("lead-a")).toBe("Call after the site visit");
  });

  it("clears a draft after a successful save or explicit discard", () => {
    saveLeadNoteDraft("lead-a", "Unsaved text");
    expect(clearLeadNoteDraft("lead-a")).toBe(true);
    expect(restoreLeadNoteDraft("lead-a")).toBe("");
  });

  it("removes empty and whitespace-only drafts", () => {
    saveLeadNoteDraft("lead-a", "Existing text");
    expect(saveLeadNoteDraft("lead-a", "   \n  ")).toBe(true);
    expect(restoreLeadNoteDraft("lead-a")).toBe("");
  });

  it("isolates storage keys when switching between leads", () => {
    saveLeadNoteDraft("lead-a", "Draft for A");
    saveLeadNoteDraft("lead-b", "Draft for B");
    expect(restoreLeadNoteDraft("lead-a")).toBe("Draft for A");
    expect(restoreLeadNoteDraft("lead-b")).toBe("Draft for B");
  });

  it("catches sessionStorage access and quota failures", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("storage disabled");
      },
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {
        throw new Error("storage disabled");
      },
    });
    expect(restoreLeadNoteDraft("lead-a")).toBe("");
    expect(saveLeadNoteDraft("lead-a", "Draft")).toBe(false);
    expect(clearLeadNoteDraft("lead-a")).toBe(false);
  });
});
