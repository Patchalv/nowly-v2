/**
 * Calling `ensure_account()` with one retry for a known Neon cold-start race.
 *
 * The first Data API request after the Neon compute wakes from scale-to-zero
 * can reach Postgres as `authenticated` with `auth.uid()` still NULL, so the
 * function raises `ensure_account: not authenticated` (42501). Seen in Sentry
 * NOWLY-V2-8: every event landed seconds after a compute start.
 *
 * This module has no `@/` imports so `node --test` can run its test directly.
 */

/** How long to wait before the single retry. */
export const ENSURE_ACCOUNT_RETRY_DELAY_MS = 500;

type RpcError = { code: string; message: string };

/**
 * True for the error `ensure_account()` raises when `auth.uid()` is NULL.
 * Other 42501s (such as "permission denied for function") don't match.
 */
export function isColdStartAuthError(error: RpcError): boolean {
  return (
    error.code === '42501' &&
    error.message.includes('ensure_account: not authenticated')
  );
}

/**
 * Runs `call`, and if it fails with the cold-start error, waits `retryDelayMs`
 * and runs it once more. Returns the last error (or null) and whether it
 * retried.
 */
export async function callEnsureAccount<E extends RpcError>(
  call: () => PromiseLike<{ error: E | null }>,
  wait: (ms: number) => Promise<void>,
  retryDelayMs: number
): Promise<{ error: E | null; retried: boolean }> {
  const first = await call();
  if (!first.error || !isColdStartAuthError(first.error)) {
    return { error: first.error, retried: false };
  }

  await wait(retryDelayMs);
  const second = await call();
  return { error: second.error, retried: true };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
