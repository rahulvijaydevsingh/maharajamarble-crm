/**
 * Mobile entry point of the shared INVARIANT-04 guard.
 *
 * The implementation now lives in `@/lib/staffAttribution` so the Desktop and
 * the Mobile workspace share ONE attribution rule: a canonical staff full
 * name, never an email address and never a UUID.
 *
 * This module only re-exports it, so every existing mobile import keeps
 * working unchanged.
 */
export * from '@/lib/staffAttribution';
