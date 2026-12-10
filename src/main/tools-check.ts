import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { OracleBinds, OracleExecuteResult } from './connections/oracle-driver';
import { QueryLibrary } from './tools/library';
import { disableOutput, drainOutput, enableOutput } from './tools/output';
import { checkConditions, columnDefaults, displayPlan, indexExpressions, sessionMonitor, sourceSearch } from './tools/oracle-tools';

const outputSql = "BEGIN SYS.DBMS_OUTPUT.PUT_LINE('Mensaje de la fase 10'); END;";

export function createToolsFixture(owner: string) {
  let enabled = false;
  let buffer: string[] = [];
  let saved = '';
  let explained = false;
  return <Row>(sql: string, binds: OracleBinds, autoCommit?: boolean): OracleExecuteResult<Row> | undefined => {
    const rows = (data: unknown[]): OracleExecuteResult<Row> => {
      assert.equal(autoCommit, false);
      return { rows: data as Row[] };
    };
    if (sql === outputSql) {
      if (enabled) buffer.push('Mensaje de la fase 10');
      return rows([]);
    }
    if (sql.includes('"DEMO_PROCEDURE"(') && enabled) buffer.push('Mensaje del procedimiento');
    if (sql === enableOutput) {
      assert.ok(!enabled);
      enabled = true;
      return rows([]);
    }
    if (sql === drainOutput) {
      assert.equal(autoCommit, false);
      assert.ok(enabled);
      assert.equal(typeof binds.lines === 'object' && binds.lines?.maxArraySize, 201);
      return { outBinds: { lines: buffer, amount: buffer.length } };
    }
    if (sql === disableOutput) {
      assert.ok(enabled);
      enabled = false;
      buffer = [];
      return rows([]);
    }
    if (sql.startsWith('SAVEPOINT STUDIO_')) {
      assert.ok(!saved);
      saved = sql.slice('SAVEPOINT '.length);
      return rows([]);
    }
    if (sql.startsWith('EXPLAIN PLAN SET STATEMENT_ID')) {
      assert.ok(saved && sql.includes(`'${saved}' INTO PLAN_TABLE FOR `));
      if (sql.includes('DENIED_PLAN')) throw Object.assign(new Error('ORA-01031'), { code: 'ORA-01031' });
      if (sql.includes(':value')) assert.deepEqual(binds, { VALUE: null });
      explained = true;
      return rows([]);
    }
    if (sql === displayPlan) {
      assert.equal(binds.statementId, saved);
      assert.ok(explained);
      return rows([{ line: 'Plan hash value: 123' }, { line: 'TABLE ACCESS FULL' }]);
    }
    if (sql.startsWith('ROLLBACK TO SAVEPOINT STUDIO_')) {
      assert.equal(sql, `ROLLBACK TO SAVEPOINT ${saved}`);
      saved = '';
      explained = false;
      return rows([]);
    }
    if (sql === sessionMonitor) {
      if (owner !== 'HR') throw Object.assign(new Error('ORA-00942'), { code: 'ORA-00942' });
      assert.ok(binds.activeOnly === 0 || binds.activeOnly === 1);
      return rows([{ sid: 81, serial: 12, username: owner, status: 'ACTIVE', machine: 'DEV',
        program: 'SQL Studio', sqlId: 'testid', event: 'CPU', blockedBy: null, seconds: 4, catalogRow: 1 }]);
    }
    if (sql === sourceSearch) {
      assert.equal(binds.term, 'P_COUNT');
      assert.ok(binds.owner === 'HR' || binds.owner === null);
      return rows([{ owner, name: 'DEMO_PROCEDURE', kind: 'PROCEDURE', line: 4,
        snippet: '  P_COUNT := P_COUNT + 1;', catalogRow: 1 }]);
    }
    if (sql === columnDefaults) return rows([{ name: 'EMPLOYEE_ID', value: owner === 'HR' ? '1' : '2' }]);
    if (sql === checkConditions || sql === indexExpressions) return rows([]);
    return undefined;
  };
}

export async function verifyTools(window: BrowserWindow, directory: string): Promise<void> {
  const path = join(directory, 'query-library-check.sqlite');
  const library = new QueryLibrary(path);
  const original = library.saveFavorite(null, 'Cierre mensual', 'SELECT 1 FROM DUAL');
  library.record({ profile: 'session', sql: 'SELECT :token FROM DUAL', elapsedMs: 2, status: 'ok' });
  library.close();
  const reopened = new QueryLibrary(path);
  try {
    assert.equal(reopened.favorites('cierre', 0).items[0].id, original.id);
    assert.equal(reopened.history(':token', 0).items[0].sql, 'SELECT :token FROM DUAL');
    reopened.clearHistory();
    assert.deepEqual(reopened.history('', 0).items, []);
    assert.equal(reopened.favorites('', 0).items.length, 1);
  } finally {
    reopened.close();
  }
  await window.webContents.executeJavaScript(`(${verifyToolsIpc.toString()})(${JSON.stringify(outputSql)})`);
  await window.webContents.executeJavaScript(`(${verifyToolsUi.toString()})()`);
  console.log('OK: DBMS_XPLAN, DBMS_OUTPUT, historial y favoritos SQLite, comparación, monitor y búsqueda global de código');
}

async function verifyToolsIpc(outputSql: string): Promise<void> {
  const desktop = window.sqlStudio!;
  const list = await desktop.connections.list();
  if (!list.ok) throw new Error(list.message);
  const hr = list.value.find(item => item.username === 'HR');
  const sales = list.value.find(item => item.username === 'SALES');
  if (!hr || !sales || !hr.connected) throw new Error('Faltan perfiles Oracle de prueba');
  if (!sales.connected && !(await desktop.connections.connect(sales.id, 'synthetic')).ok) throw new Error('No se pudo conectar SALES');
  const api = desktop.tools;
  const source = (text: string) => ({ text, mode: 'script' as const, cursor: 0, firstLine: 1 });
  const run = (text: string, captureOutput = false, recordHistory = false) =>
    desktop.execution.run(hr.id, crypto.randomUUID(), source(text), [], false, { captureOutput, recordHistory });
  await run('INSERT INTO X VALUES (1)');
  const bad = await api.explain(hr.id, source('SELECT * FROM DENIED_PLAN'));
  if (bad.ok || !bad.message.includes('DBMS_XPLAN')) throw new Error('No se informó el error de permisos de Explain Plan');
  const plan = await api.explain(hr.id, source('SELECT :value FROM dual'));
  if (!plan.ok || !plan.value.includes('TABLE ACCESS FULL')) throw new Error(`Plan estimado incorrecto: ${JSON.stringify(plan)}`);
  if ((await api.explain(hr.id, source('DROP TABLE X'))).ok) throw new Error('Se permitió DDL en Explain Plan');
  const pending = await run('SELECT pending FROM dual');
  if (!pending.ok || pending.value.statements[0]?.rows?.[0]?.[0] !== 1) throw new Error('Explain Plan alteró la transacción');
  await desktop.execution.transaction(hr.id, 'rollback');

  const captured = await run(outputSql, true, true);
  if (!captured.ok || captured.value.output?.lines.join() !== 'Mensaje de la fase 10') throw new Error('Faltó la salida DBMS_OUTPUT');
  const empty = await run('SELECT 8 FROM DUAL /* phase10-private */', true);
  if (!empty.ok || empty.value.output?.lines.length !== 0) throw new Error('La captura reutilizó líneas de una ejecución diferente');
  const history = await api.history('fase 10', 0);
  const privateRun = await api.history('phase10-private', 0);
  if (!history.ok || history.value.items[0]?.sql !== outputSql || !privateRun.ok || privateRun.value.items.length) {
    throw new Error('El historial no guardó el SQL correcto o ignoró la pausa');
  }
  const favorite = await api.saveFavorite(null, 'Salida de prueba', outputSql);
  if (!favorite.ok) throw new Error(favorite.message);
  if (!(await api.saveFavorite(favorite.value.id, 'Salida capturada', outputSql)).ok) throw new Error('No se actualizó el favorito');
  const removed = await api.saveFavorite(null, 'Eliminar', 'SELECT 1 FROM DUAL');
  if (!removed.ok || !(await api.removeFavorite(removed.value.id, true)).ok) throw new Error('No se eliminó el favorito');
  const hits = await api.source(hr.id, 'P_COUNT', 'HR', 0);
  if (!hits.ok || hits.value.items[0]?.line !== 4) throw new Error('No se encontraron las líneas del fuente');
  const a = { profile: hr.id, owner: 'HR', name: 'EMPLOYEES' };
  const b = { profile: sales.id, owner: 'SALES', name: 'EMPLOYEES' };
  const diff = await api.compare(a, b);
  if (!diff.ok || !diff.value.some(row => row.kind === 'Columna' && row.left?.includes('DEFAULT 1') && row.right?.includes('DEFAULT 2'))) {
    throw new Error('La comparación omitió el cambio de valor predeterminado');
  }
  const session = await api.sessions(hr.id, true, 0);
  const denied = await api.sessions(sales.id, false, 0);
  if (!session.ok || session.value.items[0]?.sid !== 81 || denied.ok || !denied.message.includes('V_$SESSION')) {
    throw new Error('El monitor no respetó los permisos o no devolvió la sesión');
  }
}

async function verifyToolsUi(): Promise<void> {
  const waitFor = async <T>(find: () => T | undefined | null | false, error: string): Promise<T> => {
    for (let count = 0; count < 120; count++) {
      const result = find();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(error);
  };
  const button = (name: string, scope: ParentNode = document) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim() === name && !item.disabled);
  const click = async (name: string, scope: ParentNode = document) =>
    (await waitFor(() => button(name, scope), `Falta el botón ${name}`)).click();
  document.querySelector<HTMLButtonElement>('button[aria-label="Búsqueda global"]')?.click();
  const dialog = await waitFor(() => document.querySelector<HTMLDialogElement>('sql-studio-tools dialog[open]'), 'No se abrió la búsqueda global');
  const mode = dialog.querySelector<HTMLSelectElement>('select[name=mode]')!;
  mode.value = 'source';
  mode.dispatchEvent(new Event('change', { bubbles: true }));
  const term = dialog.querySelector<HTMLInputElement>('input[name=term]')!;
  term.value = 'P_COUNT';
  term.dispatchEvent(new Event('input', { bubbles: true }));
  await click('Buscar', dialog);
  await click('HR.DEMO_PROCEDURE · PROCEDURE · línea 4', dialog);
  await waitFor(() => document.body.innerText.includes('Lín. 4, col. 1'), 'La búsqueda no llevó a la línea de Monaco');

  await click('Herramientas');
  await click('Consultas favoritas…');
  await waitFor(() => dialog.textContent?.includes('Salida capturada'), 'No se mostró la consulta favorita');
  await click('Abrir en editor', dialog);
  await click('Herramientas');
  await click('Activar captura DBMS_OUTPUT');
  await click('Ejecutar');
  await click('DBMS_OUTPUT');
  await waitFor(() => document.querySelector('sql-studio-dbms-output pre')?.textContent?.includes('Mensaje de la fase 10'),
    'El panel de DBMS_OUTPUT no mostró la salida');
}
