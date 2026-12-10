import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ipcMessage, oracleMessage } from '../src/main/errors';
import { SqlEngine } from '../src/main/execution/engine';
import { validatePayload } from '../src/main/ipc-payload';
import type { OracleSession } from '../src/main/connections/oracle-driver';
import type { SqlSource } from '../src/shared/execution';

const constants = { OUT_FORMAT_ARRAY: 1, BIND_IN: 1, BIND_OUT: 2, BIND_INOUT: 3, NUMBER: 4, STRING: 5 };
const source = (text: string): SqlSource => ({ text, mode: 'script', cursor: 0, firstLine: 1 });

test('IPC accepts plain data and rejects cycles, non-finite numbers, buffers and oversized text', () => {
  validatePayload([{ values: [null, undefined, true, 8, 'á'] }]);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const invalid of [cycle, Number.NaN, Infinity, Buffer.from('abc'), 'a'.repeat(32 * 1024 * 1024 + 1),
    JSON.parse('{"__proto__": {}}')]) {
    assert.throws(() => validatePayload([invalid]), /IPC/);
  }
});

test('public Oracle errors keep their code and omit raw server details', () => {
  const secret = 'EXAMPLE_SECRET';
  const error = Object.assign(new Error(secret), { code: 'ORA-03113' });
  assert.match(oracleMessage(error), /^ORA-03113: Se perdió/);
  assert.ok(!ipcMessage(error).includes(secret));
  assert.equal(ipcMessage(new Error(secret)), 'No se pudo completar la operación.');
});

test('confirmation preview includes destructive statements and production procedures', () => {
  const engine = new SqlEngine({ withSession: async () => assert.fail(), isProduction: id => id === 'prod' }, constants);
  const sql = source('SELECT 1 FROM dual;\nUPDATE t SET x=0;\nBEGIN NULL; END;');
  assert.deepEqual(engine.preview(sql, 'dev').destructiveLines, [2]);
  assert.deepEqual(engine.preview(sql, 'prod').destructiveLines, [2, 3]);
  assert.deepEqual(engine.preview(source('ALTER SYSTEM CHECKPOINT'), 'prod').destructiveLines, [1]);
});

test('fetch is limited to 200 rows, requests batches of at most 25 and closes both cursors', async () => {
  const batches: number[] = [];
  let closures = 0;
  const session = {
    async execute() {
      return {
        metaData: [{ name: 'NUM' }],
        resultSet: {
          async getRows(count: number) { batches.push(count); return Array.from({ length: count }, () => [1]); },
          async close() { closures++; },
        },
        implicitResults: [{ async close() { closures++; } }],
      };
    },
  } as unknown as OracleSession;
  const engine = new SqlEngine({ withSession: async (_id, work) => work(session) }, constants);
  const result = await engine.run('dev', 'job', source('SELECT 1 FROM dual'), [], false);
  assert.equal(result.statements[0].rows?.length, 200);
  assert.equal(result.statements[0].truncated, true);
  assert.ok(batches.every(size => size <= 25));
  assert.equal(batches.reduce((total, size) => total + size), 201);
  assert.equal(closures, 2);
});

test('cancellation interrupts getRows, closes the cursor and stops the script', async () => {
  let notify!: () => void;
  const fetching = new Promise<void>(resolve => { notify = resolve; });
  let interrupt!: (error: Error) => void;
  let closed = false;
  let executions = 0;
  const session = {
    async execute() {
      executions++;
      return {
        metaData: [{ name: 'NUM' }],
        resultSet: {
          getRows() { return new Promise((_resolve, reject) => { interrupt = reject; notify(); }); },
          async close() { closed = true; },
        },
      };
    },
    async break() { interrupt(Object.assign(new Error('cancelled'), { code: 'ORA-01013' })); },
  } as unknown as OracleSession;
  const engine = new SqlEngine({ withSession: async (_id, work) => work(session) }, constants);
  const result = engine.run('dev', 'job', source('SELECT 1 FROM dual; SELECT 2 FROM dual'), [], false);
  await fetching;
  await engine.cancel('job');
  assert.equal((await result).cancelled, true);
  assert.equal(executions, 1);
  assert.equal(closed, true);
});
