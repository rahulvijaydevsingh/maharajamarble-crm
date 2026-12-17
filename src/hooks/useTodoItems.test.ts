import { describe, expect, it } from 'vitest';
import {
  getTodoStarUpdatePayload,
  rollbackTodoStarState,
  shouldApplyIncomingTodoItem,
  shouldStartTodoStarMutation,
} from './todoItemReconciliation';

describe('todo star mutation payload', () => {
  it.each([true, false])('writes explicit is_starred=%s and no attribution', (nextStarred) => {
    const payload = getTodoStarUpdatePayload(nextStarred);
    expect(payload).toEqual({ is_starred: nextStarred });
    expect(payload).not.toHaveProperty('updated_by');
  });
});

describe('todo star mutation guards and rollback', () => {
  it('blocks a second mutation for an item already in flight', () => {
    const inFlight = new Set<string>();
    expect(shouldStartTodoStarMutation('todo-1', inFlight)).toBe(true);
    inFlight.add('todo-1');
    expect(shouldStartTodoStarMutation('todo-1', inFlight)).toBe(false);
    expect(shouldStartTodoStarMutation('todo-2', inFlight)).toBe(true);
  });

  it('rolls back only is_starred and preserves unrelated row fields', () => {
    const rows = [{ id: 'todo-1', is_starred: true, title: 'Updated title' }];
    expect(rollbackTodoStarState(rows, 'todo-1', false)).toEqual([
      { id: 'todo-1', is_starred: false, title: 'Updated title' },
    ]);
  });
});

describe('todo item timestamp reconciliation', () => {
  const current = {
    id: 'todo-1',
    updated_at: '2026-12-17T10:00:00.000Z',
    is_starred: true,
  };
  const newer = {
    id: 'todo-1',
    updated_at: '2026-12-17T10:00:02.000Z',
    is_starred: false,
  };
  const older = {
    id: 'todo-1',
    updated_at: '2026-12-17T09:59:59.000Z',
    is_starred: false,
  };

  it('rejects incoming rows while the same item is in flight', () => {
    expect(shouldApplyIncomingTodoItem(current, newer, true)).toBe(false);
  });

  it('rejects an older realtime/refetch row after a confirmed update', () => {
    expect(shouldApplyIncomingTodoItem(
      current,
      older,
      false,
      Date.parse(current.updated_at),
    )).toBe(false);
  });

  it('rejects an older row than the current cache without a confirmation marker', () => {
    expect(shouldApplyIncomingTodoItem(current, older, false)).toBe(false);
  });

  it('accepts a newer update and an equal timestamp when no mutation is in flight', () => {
    expect(shouldApplyIncomingTodoItem(current, newer, false)).toBe(true);
    expect(shouldApplyIncomingTodoItem(current, current, false)).toBe(true);
  });

  it('accepts a previously unseen row', () => {
    expect(shouldApplyIncomingTodoItem(undefined, current, false)).toBe(true);
  });
});
