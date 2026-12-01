import { TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import type { ErrorService } from '@/libs/error/error.types';
import { type IoDeadlineEndpoint, isIoDeadlineEndpoint } from '@/libs/http/io-deadline.types';

export const AUTH_IO_TIMEOUT_MS = 15_000;

/**
 * Links a deadline AbortSignal with an optional caller AbortSignal so whichever
 * aborts first immediately aborts the combined signal and detaches both
 * listeners (even if the wrapped work ignores abort and never settles).
 */
export function linkAbortSignals(
  deadlineSignal: AbortSignal,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!callerSignal) return { signal: deadlineSignal, cleanup: () => {} };
  const controller = new AbortController();
  const cleanup = () => {
    callerSignal.removeEventListener('abort', onCallerAbort);
    deadlineSignal.removeEventListener('abort', onDeadlineAbort);
  };
  const abortFrom = (source: AbortSignal) => {
    cleanup();
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  const onCallerAbort = () => abortFrom(callerSignal);
  const onDeadlineAbort = () => abortFrom(deadlineSignal);
  if (callerSignal.aborted) {
    abortFrom(callerSignal);
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (deadlineSignal.aborted) {
    abortFrom(deadlineSignal);
    return { signal: controller.signal, cleanup: () => {} };
  }
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  deadlineSignal.addEventListener('abort', onDeadlineAbort, { once: true });
  return { signal: controller.signal, cleanup };
}

/**
 * Bounds one IO result, including response-body reads. Native fetch callers
 * must use the signal. SDK calls cannot be canceled, so use this only around
 * their individual IO steps, never an application workflow with later writes.
 * A late result/rejection is consumed and cannot resume the awaiting caller.
 */
export async function withIoDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  options: { service: ErrorService; operation: string; timeoutMs: number; ioEndpoint?: IoDeadlineEndpoint },
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, 'The request took too long. Please retry.', {
        service: options.service,
        operation: options.operation,
        context: {
          timeoutMs: options.timeoutMs,
          ioDeadline: true,
          ...(isIoDeadlineEndpoint(options.ioEndpoint) ? { ioEndpoint: options.ioEndpoint } : {}),
        },
      });
      reject(error);
      controller.abort(error);
    }, options.timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer!);
  }
}
