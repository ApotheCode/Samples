// @provenance new

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { delay } from '../src/async';

describe('delay', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('resolves after the requested time and not before', async () => {
    let done = false;
    const p = delay(1000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(delay(1000, ctrl.signal)).rejects.toThrow('aborted');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects and clears its timer when aborted mid-wait', async () => {
    const ctrl = new AbortController();
    const p = delay(10_000, ctrl.signal);
    expect(vi.getTimerCount()).toBe(1);
    ctrl.abort();
    await expect(p).rejects.toThrow('aborted');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('removes the same abort listener it added once it resolves', async () => {
    const ctrl = new AbortController();
    const added = vi.spyOn(ctrl.signal, 'addEventListener');
    const removed = vi.spyOn(ctrl.signal, 'removeEventListener');
    const p = delay(10, ctrl.signal);
    expect(added).toHaveBeenCalledTimes(1);
    expect(added.mock.calls[0]?.[0]).toBe('abort');
    const handler = added.mock.calls[0]?.[1];
    expect(typeof handler).toBe('function');
    expect(removed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toBeUndefined();
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', handler);
  });
});
