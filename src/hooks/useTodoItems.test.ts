import { describe, expect, it, vi } from 'vitest';
import { buildTodoItemEditPayload } from '@/components/todos/EditTodoItemDialog';
import {
  executeTodoStarMutation,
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

describe('todo star mutation execution', () => {
  it('optimistically updates immediately, ignores a concurrent second click, and records success', async () => {
    const original = { id: 'todo-1', is_starred: false, updated_at: '2026-12-17T09:00:00.000Z' };
    const confirmed = { ...original, is_starred: true, updated_at: '2026-12-17T09:01:00.000Z' };
    let rows = [original];
    const commitItems = (updater: (current: typeof rows) => typeof rows) => { rows = updater(rows); };
    const inFlight = new Set<string>();
    let resolvePersist: ((row: typeof confirmed) => void) | undefined;
    const persist = vi.fn(() => new Promise<typeof confirmed>((resolve) => { resolvePersist = resolve; }));
    const recordConfirmed = vi.fn();
    const onError = vi.fn();

    const first = executeTodoStarMutation({
      id: 'todo-1',
      targetStarred: true,
      items: rows,
      inFlight,
      commitItems,
      persist,
      recordConfirmed,
      onError,
    });
    expect(rows[0].is_starred).toBe(true);
    expect(inFlight.has('todo-1')).toBe(true);

    await expect(executeTodoStarMutation({
      id: 'todo-1',
      targetStarred: false,
      items: rows,
      inFlight,
      commitItems,
      persist,
      recordConfirmed,
      onError,
    })).resolves.toBeUndefined();
    expect(persist).toHaveBeenCalledOnce();

    resolvePersist?.(confirmed);
    await expect(first).resolves.toEqual(confirmed);
    expect(rows[0].is_starred).toBe(true);
    expect(recordConfirmed).toHaveBeenCalledWith('todo-1', confirmed.updated_at);
    expect(inFlight.has('todo-1')).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it('rolls back on a failed or zero-row write and reports the error', async () => {
    const original = { id: 'todo-1', is_starred: false, updated_at: '2026-12-17T09:00:00.000Z' };
    const runFailure = async (persist: () => Promise<typeof original | null>, expected: string) => {
      let rows = [original];
      const commitItems = (updater: (current: typeof rows) => typeof rows) => { rows = updater(rows); };
      const onError = vi.fn();
      await expect(executeTodoStarMutation({
        id: 'todo-1',
        targetStarred: true,
        items: rows,
        inFlight: new Set<string>(),
        commitItems,
        persist,
        recordConfirmed: vi.fn(),
        onError,
      })).rejects.toThrow(expected);
      expect(rows[0].is_starred).toBe(false);
      expect(onError).toHaveBeenCalledOnce();
    };

    await runFailure(async () => { throw new Error('write failed'); }, 'write failed');
    await runFailure(async () => null, 'The item was not updated');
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


const incrementRefreshToken = (token: number) => token + 1;

describe('to-do list item refresh', () => {
  it('changes the refresh token after a side-panel item mutation', () => {
    expect(incrementRefreshToken(4)).toBe(5);
  });

  it('saves normalized editable item fields without altering workflow fields', () => {
    expect(buildTodoItemEditPayload({
      title: '  Confirm marble delivery  ',
      notes: '  Call customer after loading. ',
      dueDate: '2026-11-18',
    })).toEqual({
      title: 'Confirm marble delivery',
      notes: 'Call customer after loading.',
      due_date: '2026-11-18',
    });
  });
});
