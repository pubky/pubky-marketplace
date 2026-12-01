import { describe, expect, it, vi } from 'vitest';
import { linkAbortSignals } from './io-deadline';

describe('linkAbortSignals', () => {
  it('returns the deadline signal directly when no caller signal is provided', () => {
    const deadline = new AbortController();
    const linked = linkAbortSignals(deadline.signal);

    expect(linked.signal).toBe(deadline.signal);
    expect(() => linked.cleanup()).not.toThrow();
  });

  it('aborts promptly once when caller aborts before deadline and detaches both listeners', () => {
    const deadline = new AbortController();
    const caller = new AbortController();
    const removeCallerSpy = vi.spyOn(caller.signal, 'removeEventListener');
    const removeDeadlineSpy = vi.spyOn(deadline.signal, 'removeEventListener');
    const linked = linkAbortSignals(deadline.signal, caller.signal);
    const onAbort = vi.fn();
    linked.signal.addEventListener('abort', onAbort);

    const callerReason = new DOMException('Caller cancelled', 'AbortError');
    caller.abort(callerReason);
    deadline.abort(new Error('late deadline'));

    expect(linked.signal.aborted).toBe(true);
    expect(linked.signal.reason).toBe(callerReason);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(removeCallerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(removeDeadlineSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('detaches caller listener immediately when deadline aborts even without cleanup()', () => {
    const deadline = new AbortController();
    const caller = new AbortController();
    const removeCallerSpy = vi.spyOn(caller.signal, 'removeEventListener');
    const linked = linkAbortSignals(deadline.signal, caller.signal);
    const onAbort = vi.fn();
    linked.signal.addEventListener('abort', onAbort);

    const deadlineReason = new Error('timed out');
    deadline.abort(deadlineReason);
    caller.abort(new Error('late caller abort'));

    expect(linked.signal.aborted).toBe(true);
    expect(linked.signal.reason).toBe(deadlineReason);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(removeCallerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('detaches both listeners on cleanup() so a later caller abort has no effect', () => {
    const deadline = new AbortController();
    const caller = new AbortController();
    const removeCallerSpy = vi.spyOn(caller.signal, 'removeEventListener');
    const removeDeadlineSpy = vi.spyOn(deadline.signal, 'removeEventListener');
    const linked = linkAbortSignals(deadline.signal, caller.signal);
    const onAbort = vi.fn();
    linked.signal.addEventListener('abort', onAbort);

    linked.cleanup();
    caller.abort(new Error('late abort'));

    expect(linked.signal.aborted).toBe(false);
    expect(onAbort).not.toHaveBeenCalled();
    expect(removeCallerSpy).toHaveBeenCalledTimes(1);
    expect(removeDeadlineSpy).toHaveBeenCalledTimes(1);
  });

  it('returns an already-aborted signal without attaching listeners when caller or deadline is pre-aborted', () => {
    const deadline = new AbortController();
    const caller = new AbortController();
    caller.abort(new Error('already aborted'));
    const addCallerSpy = vi.spyOn(caller.signal, 'addEventListener');
    const addDeadlineSpy = vi.spyOn(deadline.signal, 'addEventListener');

    const linked = linkAbortSignals(deadline.signal, caller.signal);

    expect(linked.signal.aborted).toBe(true);
    expect(addCallerSpy).not.toHaveBeenCalled();
    expect(addDeadlineSpy).not.toHaveBeenCalled();
  });
});
