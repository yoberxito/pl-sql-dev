import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import type { OracleBinds, OracleExecuteResult } from './connections/oracle-driver';
import { parseSource, splitScript } from './execution/script';

export function executionFixture() {
  let pending = 0;
  let committed = 0;
  let interrupt: (() => void) | undefined;
  const commit = async () => { committed += pending; pending = 0; };
  const rollback = async () => { pending = 0; };
  return {
    commit, rollback,
    async break() { interrupt?.(); },
    async execute<Row>(sql: string, binds: OracleBinds, options: import('./connections/oracle-driver').OracleExecuteOptions):
    Promise<OracleExecuteResult<Row>> {
      assert.equal(options.autoCommit, false);
      if (/^CREATE\s/i.test(sql)) {
        await commit();
        return {};
      }
      if (/^INSERT\s/i.test(sql)) {
        pending++;
        return { rowsAffected: 1 };
      }
      if (/^UPDATE\s/i.test(sql)) return { rowsAffected: 2 };
      if (/^DELETE\s/i.test(sql)) return { rowsAffected: 3 };
      if (/^BEGIN\s/i.test(sql)) return { outBinds: { ANSWER: 42 } };
      if (/SLOW/i.test(sql)) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 3000);
          interrupt = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('ORA-01013: user requested cancel of current operation'), { code: 'ORA-01013' }));
          };
        }).finally(() => { interrupt = undefined; });
      }
      if (/LOST_SESSION/i.test(sql)) {
        throw Object.assign(new Error('raw-detail-must-not-leave-main'), { code: 'ORA-03113' });
      }
      if (/INVALID/i.test(sql)) throw Object.assign(new Error('ORA-00942: table or view does not exist'), { code: 'ORA-00942' });
      if (/^SELECT\s/i.test(sql)) {
        const bind = binds.VAL;
        const value = bind && typeof bind === 'object' ? bind.val : bind;
        const rows = /MANY/i.test(sql) ? Array.from({ length: 1000 }, (_, index) => [index]) : [[
          /PENDING/i.test(sql) ? pending : /COMMITTED/i.test(sql) ? committed : value ?? 1,
        ]];
        const metaData = [{ name: 'VALUE' }];
        if (!options.resultSet) return { metaData, rows: rows as Row[] };
        assert.equal(options.prefetchRows, 0);
        assert.equal(options.fetchArraySize, 25);
        let offset = 0;
        let closed = false;
        return { metaData, resultSet: {
          async getRows(count) {
            assert.ok(!closed && count > 0 && count <= 25);
            const batch = rows.slice(offset, offset + count);
            offset += batch.length;
            return batch as Row[];
          },
          async close() { assert.ok(!closed); closed = true; },
        } };

      }
      assert.fail('Sentencia no contemplada por el driver simulado');
    },
  };
}

export async function verifyExecution(window: BrowserWindow): Promise<void> {
  verifyParser();
  await window.webContents.executeJavaScript(`(${verifyExecutionIpc.toString()})()`);
  await window.webContents.executeJavaScript(`(${openExecutionTab.toString()})()`);
  await window.webContents.insertText('select :val from dual;');
  await window.webContents.executeJavaScript(`(${verifyExecutionUi.toString()})()`);
  await window.webContents.executeJavaScript(`(${openExecutionTab.toString()})()`);
  await window.webContents.insertText('select 1 from dual;\nselect slow from dual;');
  await window.webContents.executeJavaScript(`(${verifyExecutionProgress.toString()})()`);
  await window.webContents.executeJavaScript(`(${openExecutionTab.toString()})()`);
  await window.webContents.insertText('select many from dual;');
  await window.webContents.executeJavaScript(`(${verifyContinuousResults.toString()})()`);
  console.log('OK: delimitadores Oracle, binds, resultados, autocommit, DDL, sesiones, cancelación y controles SQL');
}

function verifyParser(): void {
  const text = [
    '-- comentario ; :NO',
    "select 'a'';b', q'[; :NO",
    "/",
    "]', :val from dual;",
    'DECLARE',
    '  n NUMBER;',
    'BEGIN',
    '  n := :amount;',
    '  IF n > 0 THEN n := n + 1; END IF;',
    'END;',
    '/',
    'CREATE OR REPLACE EDITIONABLE TRIGGER trg BEFORE INSERT ON t',
    'FOR EACH ROW BEGIN :new.id := :old.id; END;',
    '/',
    'select "a;b" from "T";',
  ].join('\n');
  const statements = splitScript(text);
  assert.deepEqual(statements.map(info => [info.verb, info.line, info.bindNames]), [
    ['SELECT', 2, ['VAL']], ['DECLARE', 5, ['AMOUNT']], ['CREATE', 12, []], ['SELECT', 15, []],
  ]);
  assert.equal(statements[1].text.endsWith('END;'), true);
  assert.equal(statements[2].implicitCommit, true);
  assert.equal(statements[3].text.endsWith(';'), false);
  assert.equal(splitScript('ALTER SESSION SET NLS_DATE_FORMAT = \'YYYY\';')[0].implicitCommit, false);
  assert.equal(splitScript('select 4 / 2 from dual\n/\n')[0].text, 'select 4 / 2 from dual');
  const withFunction = splitScript('WITH FUNCTION n RETURN NUMBER IS BEGIN RETURN 1; END;\nSELECT n() FROM dual;\n/');
  assert.equal(withFunction.length, 1);
  assert.ok(withFunction[0].text.includes('RETURN 1; END;'));
  assert.ok(!withFunction[0].text.endsWith(';'));
  const types = splitScript('CREATE TYPE T AS OBJECT (id NUMBER);\n/\nCREATE TYPE BODY T AS MEMBER PROCEDURE p IS BEGIN NULL; END; END;\n/');
  assert.equal(types.length, 2);
  assert.ok(!types[0].text.endsWith(';'));
  assert.ok(types[1].text.endsWith('END;'));
  const unfinished = "SELECT 1 FROM dual;\nSELECT '";
  assert.equal(parseSource({ text: unfinished, mode: 'current', cursor: 5, firstLine: 1 })[0].text, 'SELECT 1 FROM dual');
  assert.throws(() => splitScript("select q'[incomplete"), /sin cerrar/);
  assert.throws(() => splitScript("select 'incomplete"), /sin cerrar/);
  assert.throws(() => splitScript('/* unfinished'), /sin cerrar/);
  assert.equal(parseSource({ text, mode: 'current', cursor: text.indexOf('n NUMBER'), firstLine: 1 })[0].verb, 'DECLARE');
  assert.equal(parseSource({ text: 'SELECT :num FROM DUAL;', mode: 'selection', cursor: 0, firstLine: 23 })[0].line, 23);
}

async function verifyExecutionIpc(): Promise<void> {
  const sql = window.sqlStudio!;
  const profiles = await sql.connections.list();
  if (!profiles.ok) throw new Error(profiles.message);
  const first = profiles.value.find(profile => profile.connected);
  const second = profiles.value.find(profile => !profile.connected);
  if (!first || !second) throw new Error('Faltan perfiles de prueba de transacciones');
  if (!(await sql.connections.connect(second.id, 'synthetic')).ok) throw new Error('No se conectó el segundo perfil');

  const source = (text: string, firstLine = 1) => ({ text, firstLine, mode: 'script' as const, cursor: 0 });
  const run = async (text: string, profile = first.id, confirmed = false) => {
    const result = await sql.execution.run(profile, crypto.randomUUID(), source(text), [], confirmed);
    if (!result.ok) throw new Error(result.message);
    return result.value;
  };
  const getCount = async (kind: string, profile = first.id) =>
    (await run(`SELECT ${kind} FROM dual`, profile)).statements[0]?.rows?.[0]?.[0];

  const preview = await sql.execution.preview(source('SELECT :val FROM dual;\nCREATE TABLE X (i NUMBER);', 7));
  if (!preview.ok || preview.value.bindNames.join() !== 'VAL' || preview.value.implicitCommitLines.join() !== '8') {
    throw new Error('Plan de ejecución incorrecto');
  }
  const denied = await sql.execution.run(first.id, crypto.randomUUID(), source('CREATE TABLE X (i NUMBER)'), [], false);
  if (denied.ok) throw new Error('DDL no confirmado');

  const changed = await run('INSERT INTO X VALUES (1); UPDATE X SET i = 2; DELETE FROM X;', first.id, true);
  if (changed.statements.map(item => item.rowsAffected).join() !== '1,2,3') throw new Error('Filas afectadas incorrectas');
  if (await getCount('pending') !== 1 || await getCount('committed') !== 0 || await getCount('pending', second.id) !== 0) {
    throw new Error('Los contextos no se aislaron o se confirmó con autocommit');
  }
  const rollback = await sql.execution.transaction(first.id, 'rollback');
  if (!rollback.ok || rollback.value.status !== 'ok' || await getCount('pending') !== 0) throw new Error('ROLLBACK incorrecto');
  await run('INSERT INTO X VALUES (1)');
  const commit = await sql.execution.transaction(first.id, 'commit');
  if (!commit.ok || commit.value.status !== 'ok' || await getCount('committed') !== 1) throw new Error('COMMIT incorrecto');

  await run('INSERT INTO X VALUES (1); CREATE TABLE Y (i NUMBER);', first.id, true);
  if (await getCount('committed') !== 2 || await getCount('pending') !== 0) throw new Error('No se respetó el DDL simulado');
  const error = await run('SELECT invalid FROM dual; SELECT 1 FROM dual;');
  if (error.statements.length !== 1 || !error.statements[0].message?.startsWith('ORA-00942')) {
    throw new Error('El script siguió después del error o se perdió el mensaje');
  }
  const limited = (await run('SELECT many FROM dual')).statements[0];
  if (!limited.truncated || limited.rows?.length !== 200 || !limited.cursorId) throw new Error('Falta la vista previa inicial o su cursor');
  const values = [...limited.rows];
  let more = true;
  while (more && values.length < 1000) {
    const page = await sql.execution.more(limited.cursorId);
    if (!page.ok || page.value.rows.length > 100) throw new Error('No se recuperó el siguiente lote');
    values.push(...page.value.rows);
    more = page.value.more;
  }
  if (more || values.length !== 1000 || values.some((row, index) => row[0] !== index)
    || (await sql.execution.more(limited.cursorId)).ok) throw new Error('El cursor perdió filas o siguió abierto al terminar');
  const bound = await sql.execution.run(first.id, crypto.randomUUID(), source('SELECT :val FROM dual;\nBEGIN :answer := 42; END;'),
    [{ name: 'VAL', type: 'number', direction: 'in', value: 71 }, { name: 'ANSWER', type: 'number', direction: 'out' }], false);
  if (!bound.ok || bound.value.statements[0].rows?.[0]?.[0] !== 71 || bound.value.statements[1].outBinds?.ANSWER !== 42) {
    throw new Error('Binds de entrada y salida incorrectos');
  }

  const job = crypto.randomUUID();
  const active = sql.execution.run(first.id, job, source('SELECT slow FROM dual; INSERT INTO X VALUES (1);'), [], false);
  await new Promise(resolve => setTimeout(resolve, 70));
  const cancel = await sql.execution.cancel(job);
  const finished = await active;
  if (!cancel.ok || !cancel.value || !finished.ok || !finished.value.cancelled
    || finished.value.statements.length !== 1 || finished.value.statements[0].status !== 'cancelled'
    || await getCount('pending') !== 0) throw new Error('La cancelación no interrumpió la llamada y el resto del script');
  await sql.connections.disconnect(second.id);
}

async function openExecutionTab(): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const add = document.querySelector<HTMLButtonElement>('[aria-label="Añadir pestaña"]');
    if (add && !add.disabled) {
      add.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      document.querySelector<HTMLTextAreaElement>('.monaco-editor textarea.inputarea')?.focus();
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('No se pudo abrir la pestaña para ejecutar SQL');
}

async function verifyExecutionUi(): Promise<void> {
  const waitFor = async <T>(fn: () => T | null | undefined | false, error: string): Promise<T> => {
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      const result = fn();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(error);
  };
  const run = await waitFor(() => {
    const control = document.querySelector<HTMLButtonElement>('button.run');
    return control && !control.disabled ? control : null;
  }, 'No se activó la ejecución para la sesión');
  run.click();
  const input = await waitFor(() => document.querySelector<HTMLInputElement>('dialog.execution-dialog[open] .bind-fields input'),
    'No se abrió el diálogo de binds');
  input.value = 'desde Monaco';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector<HTMLButtonElement>('dialog[open] button[type="submit"]')?.click();
  await waitFor(() => document.querySelector('.result-grid .ag-cell[col-id="field-0"]')?.textContent?.includes('desde Monaco'),
    'La vista de resultados no recibió el valor bind ejecutado desde Monaco');
  document.querySelector<HTMLButtonElement>('[aria-label="Rollback"]')?.click();
  await waitFor(() => document.querySelector('.statement-summary')?.textContent?.includes('Correcta'),
    'El control ROLLBACK no informó el resultado');
  await waitFor(() => document.querySelector('.status-execution-label')?.textContent?.trim() === 'ROLLBACK'
    && document.querySelector('.status-execution-state')?.textContent?.trim() === 'Completado',
    'ROLLBACK no informó su resultado en la barra inferior');
}

async function verifyExecutionProgress(): Promise<void> {
  const waitFor = async (check: () => unknown, message: string): Promise<void> => {
    const end = Date.now() + 3500;
    while (Date.now() < end) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(message);
  };
  const progress = () => document.querySelector<HTMLProgressElement>('.status-execution progress');
  const status = () => document.querySelector('.status-execution-state')?.textContent?.trim();
  const cancel = document.querySelector<HTMLButtonElement>('[aria-label="Cancelar ejecución"]');
  if (!cancel) throw new Error('Falta la acción de cancelación');
  document.querySelector<HTMLButtonElement>('.toolbar button.run')?.click();
  await waitFor(() => progress()?.position === -1 && status()?.includes('Esperando a Oracle'),
    'La sentencia individual no mostró progreso indeterminado');
  cancel.click();
  await waitFor(() => !progress() && status() === 'Cancelado', 'La barra no informó la cancelación de la sentencia');
  document.querySelector<HTMLButtonElement>('[aria-label="Ejecutar script"]')?.click();
  await waitFor(() => progress()?.value === 1 && progress()?.max === 2 && status()?.includes('1 de 2 sentencias'),
    'La barra no recibió el avance real del script');
  [...document.querySelectorAll<HTMLButtonElement>('.output-switch button')]
    .find(button => button.textContent?.trim() === 'Mensajes')?.click();
  await waitFor(() => document.querySelector('.execution-log li')?.textContent?.includes('Correcta') && progress()?.value === 1,
    'Mensajes no mostró la sentencia completada mientras seguía el script');
  await waitFor(() => document.querySelector('.execution-duration')?.textContent?.includes('0:01'), 'No se actualizó el tiempo transcurrido');
  cancel.click();
  await waitFor(() => !progress() && status() === 'Cancelado', 'La barra no se detuvo al cancelar el script');
  await waitFor(() => document.querySelector('.execution-log li:last-child')?.textContent?.includes('Cancelada'),
    'El registro no mostró por separado la sentencia cancelada');
}

async function verifyContinuousResults(): Promise<void> {
  const waitFor = async <T>(check: () => T | null | undefined | false, message: string): Promise<T> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(message);
  };
  (await waitFor(() => document.querySelector<HTMLButtonElement>('.toolbar button.run'), 'Falta Ejecutar')).click();
  const selector = await waitFor(() => document.querySelector<HTMLSelectElement>('.grid-page-size select'), 'Falta el selector de filas');
  const all = [...selector.options].find(option => option.textContent?.trim() === 'Todas');
  if (!all) throw new Error('Falta Todas');
  selector.value = all.value;
  selector.dispatchEvent(new Event('change', { bubbles: true }));
  const viewport = await waitFor(() => document.querySelector<HTMLElement>('.result-grid .ag-body-viewport'), 'Falta la grilla');
  const loaded = (count: number) => document.querySelector('.grid-tools')?.textContent?.includes(`${count} filas cargadas`);
  await waitFor(() => loaded(300), 'Todas no pidió el primer lote adicional');
  for (let count = 400; count <= 1000; count += 100) {
    const height = viewport.scrollHeight;
    viewport.scrollTop = viewport.scrollHeight;
    await waitFor(() => loaded(count) && viewport.scrollHeight > height, `El desplazamiento no cargó ${count} filas`);
  }
  viewport.scrollTop = viewport.scrollHeight;
  await waitFor(() => viewport.querySelector('.ag-row[row-index="999"] .ag-cell[col-id="field-0"]')?.textContent === '999',
    'No se mostró la última fila de Oracle');
}
