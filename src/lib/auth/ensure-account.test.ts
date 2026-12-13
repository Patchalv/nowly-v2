import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callEnsureAccount, isColdStartAuthError } from './ensure-account.ts';

type FakeError = { code: string; message: string };

const coldStartError: FakeError = {
  code: '42501',
  message: 'ensure_account: not authenticated',
};

function fakeRpc(results: Array<FakeError | null>) {
  const calls: number[] = [];
  const call = async () => {
    calls.push(calls.length);
    return { error: results[calls.length - 1] ?? null };
  };
  return { call, calls };
}

function fakeWait() {
  const waits: number[] = [];
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  return { wait, waits };
}

test('isColdStartAuthError matches only the not-authenticated raise', () => {
  assert.equal(isColdStartAuthError(coldStartError), true);
  assert.equal(
    isColdStartAuthError({
      code: '42501',
      message: 'permission denied for function ensure_account',
    }),
    false
  );
  assert.equal(
    isColdStartAuthError({
      code: 'P0001',
      message: 'ensure_account: no neon_auth user abc',
    }),
    false
  );
});

test('success on the first call does not retry', async () => {
  const rpc = fakeRpc([null]);
  const { wait, waits } = fakeWait();

  const result = await callEnsureAccount(rpc.call, wait, 500);

  assert.deepEqual(result, { error: null, retried: false });
  assert.equal(rpc.calls.length, 1);
  assert.deepEqual(waits, []);
});

test('cold-start error retries once after the delay and succeeds', async () => {
  const rpc = fakeRpc([coldStartError, null]);
  const { wait, waits } = fakeWait();

  const result = await callEnsureAccount(rpc.call, wait, 500);

  assert.deepEqual(result, { error: null, retried: true });
  assert.equal(rpc.calls.length, 2);
  assert.deepEqual(waits, [500]);
});

test('cold-start error on the retry too returns that error', async () => {
  const rpc = fakeRpc([coldStartError, coldStartError]);
  const { wait } = fakeWait();

  const result = await callEnsureAccount(rpc.call, wait, 500);

  assert.deepEqual(result, { error: coldStartError, retried: true });
  assert.equal(rpc.calls.length, 2);
});

test('any other error is returned without retrying', async () => {
  const other: FakeError = { code: '57014', message: 'canceling statement' };
  const rpc = fakeRpc([other]);
  const { wait, waits } = fakeWait();

  const result = await callEnsureAccount(rpc.call, wait, 500);

  assert.deepEqual(result, { error: other, retried: false });
  assert.equal(rpc.calls.length, 1);
  assert.deepEqual(waits, []);
});
