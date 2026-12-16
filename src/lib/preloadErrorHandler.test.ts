import { describe, expect, it, vi } from "vitest";
import {
  handleVitePreloadError,
  PRELOAD_RELOAD_COOLDOWN_MS,
  PRELOAD_RELOAD_STORAGE_KEY,
  type PreloadReloadEnvironment,
} from "./preloadErrorHandler";

function createEnvironment(initialTime = 1_000) {
  let now = initialTime;
  let storedValue: string | null = null;
  const reload = vi.fn();
  const env: PreloadReloadEnvironment = {
    isOnline: () => true,
    now: () => now,
    getLastReloadAt: () => storedValue,
    setLastReloadAt: (value) => {
      storedValue = value;
    },
    reload,
  };

  return {
    env,
    reload,
    setNow: (value: number) => {
      now = value;
    },
    getStoredValue: () => storedValue,
  };
}

describe("handleVitePreloadError", () => {
  it("reloads once online, stores the timestamp, and prevents the default error", () => {
    const { env, reload, getStoredValue } = createEnvironment(12_345);
    const preventDefault = vi.fn();

    expect(handleVitePreloadError({ preventDefault }, env)).toBe(true);
    expect(getStoredValue()).toBe("12345");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(PRELOAD_RELOAD_STORAGE_KEY).toBe("mm_vite_preload_reload_at");
  });

  it("does not reload or prevent the default within the cooldown window", () => {
    const { env, reload } = createEnvironment(5_000);
    const firstEvent = { preventDefault: vi.fn() };
    const secondPreventDefault = vi.fn();

    handleVitePreloadError(firstEvent, env);
    expect(handleVitePreloadError({ preventDefault: secondPreventDefault }, env)).toBe(false);

    expect(reload).toHaveBeenCalledTimes(1);
    expect(secondPreventDefault).not.toHaveBeenCalled();
  });

  it("allows a new reload after the 10-second cooldown", () => {
    const { env, reload, setNow } = createEnvironment(8_000);
    handleVitePreloadError({ preventDefault: vi.fn() }, env);

    setNow(8_000 + PRELOAD_RELOAD_COOLDOWN_MS + 1);
    const preventDefault = vi.fn();
    expect(handleVitePreloadError({ preventDefault }, env)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("skips reload while offline and leaves preventDefault uncalled", () => {
    const { env, reload } = createEnvironment();
    env.isOnline = () => false;
    const preventDefault = vi.fn();

    expect(handleVitePreloadError({ preventDefault }, env)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("fails safe when reading sessionStorage throws", () => {
    const { env, reload } = createEnvironment();
    env.getLastReloadAt = () => {
      throw new Error("Storage access denied");
    };
    const preventDefault = vi.fn();

    expect(() => handleVitePreloadError({ preventDefault }, env)).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("fails safe when writing sessionStorage throws SecurityError", () => {
    const { env, reload } = createEnvironment();
    env.setLastReloadAt = () => {
      throw Object.assign(new Error("Storage is unavailable"), { name: "SecurityError" });
    };
    const preventDefault = vi.fn();

    expect(() => handleVitePreloadError({ preventDefault }, env)).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
