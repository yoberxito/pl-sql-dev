import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { decodeTsv, encodeTsv } from '../renderer/app/grid/tsv';
import type { OracleBinds, OracleExecuteResult } from './connections/oracle-driver';
import * as metadata from './grid/metadata';
import { lockedSelectTable, simpleSelectTable } from './grid/table-ref';
import { quoteIdentifier, valueBind, type GridConstants } from './grid/values';

export function createGridFixture(owner: string) {
  let rows: unknown[][] = [
    ['1', 'Ada', '2024-01-03T13:20:00', '2024-01-03T13:20:00.123456789', 'nota', Buffer.from('aa', 'hex')],
    ['2', 'Grace', null, null, null, null],
  ];
  let saved: unknown[][] = [];
  const rowId = 'AAAZ123456789abcAA';
  const qualified = `"${owner}"."EMPLOYEES"`;
  const unkeyed = `"${owner}"."NO_KEY"`;
  const quoteOwner = (binds: OracleBinds) => binds.owner || owner;
  const bindValue = (bind: OracleBinds[string]) => bind && typeof bind === 'object' ? bind.val : bind;
  const fields = [
    ['ID', 'NUMBER', 'N'], ['NAME', 'VARCHAR2', 'Y'], ['HIRED', 'DATE', 'Y'],
    ['MODIFIED', 'TIMESTAMP(9)', 'Y'], ['NOTES', 'CLOB', 'Y'], ['ATTACHMENT', 'BLOB', 'Y'],
  ];
  return {
    execute<Row>(sql: string, binds: OracleBinds, options: { maxRows: number; autoCommit?: boolean })
      : OracleExecuteResult<Row> | undefined {
      const data = (value: unknown[]): OracleExecuteResult<Row> => ({ rows: value as Row[] });
      if (sql === metadata.heapTable) {
        return data(quoteOwner(binds) === owner && ['EMPLOYEES', 'NO_KEY'].includes(String(binds.name))
          ? [{ objectId: binds.name === 'NO_KEY' ? 2 : 1, lastDdl: '20261204090000', owner, name: binds.name, rowidAllowed: 'Y' }] : []);
      }
      if (sql === metadata.resolveRelation) {
        const name = bindValue(binds.reference);
        if (name === '"STAFF"') return { outBinds: { owner, name: 'EMPLOYEES', objectId: 1, databaseLink: null } };
        if (name === '"REMOTE_STAFF"') return { outBinds: { owner, name: 'EMPLOYEES', objectId: 1, databaseLink: 'REMOTE' } };
        return {};
      }
      if (sql === metadata.tableColumns) {
        const columns = fields.map(([name, oracleType, nullable], index) =>
          ({ name, oracleType, nullable, columnId: index + 1, virtual: 'NO' }));
        if (binds.name === 'NO_KEY') columns.push({
          name: 'UPPER_NAME', oracleType: 'VARCHAR2', nullable: 'Y', columnId: fields.length + 1, virtual: 'YES',
        });
        return data(columns);
      }
      if (sql === metadata.primaryKey) return data(binds.name === 'NO_KEY' ? [] : [{ name: 'ID' }]);
      if (sql.startsWith("SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA')")) return data([[owner]]);
      if (/^SAVEPOINT SS[GI]_/.test(sql)) { saved = rows.map(row => [...row]); return {}; }
      if (/^ROLLBACK TO SAVEPOINT SS[GI]_/.test(sql)) { rows = saved; return {}; }
      if (sql.includes(`FROM ${unkeyed} c WHERE`) && sql.includes('c.ID >= 1')) {
        assert.ok(sql.endsWith('FOR UPDATE'));
        const count = options.maxRows || 500;
        const records = Array.from({ length: count }, (_, index) =>
          [String(index + 1), 'ROWID test', null, null, null, null, 'ROWID TEST', `${rowId}${index}`]);
        let offset = 0;
        return { resultSet: {
          async getRows(size) { return records.slice(offset, offset += size) as Row[]; },
          async close() {},
        } };
      }
      if (sql.includes(`FROM ${unkeyed} WHERE ROWNUM`) || sql.includes(`FROM ${unkeyed} c WHERE ROWNUM`)) {
        return data([['1', 'ROWID test', null, null, null, null, 'ROWID TEST', rowId]]);
      }
      if (new RegExp(`FROM ${qualified}(?: c| "MiAlias")? WHERE ROWNUM`, 'i').test(sql)) {
        if (/FOR UPDATE(?: NOWAIT)?$/.test(sql)) {
          assert.equal(options.autoCommit, false);
          const filter = /ID IN \((:\w+|\d+)\)/i.exec(sql)?.[1];
          assert.ok(filter, 'La consulta editable debe conservar el filtro');
          const id = filter.startsWith(':') ? Number(bindValue(binds[filter.slice(1).toUpperCase()])) : Number(filter);
          return data(rows.filter(row => Number(row[0]) === id).map(row => [...row]));
        }
        return data(rows.map(row => [...row]).slice(0, options.maxRows));
      }
      if (sql.includes(' FOR UPDATE NOWAIT')) {
        assert.equal(options.autoCommit, false);
        if (sql.includes(unkeyed)) {
          assert.equal(binds.rid, rowId);
          return data([['1', 'ROWID test', null, null, null, null, 'ROWID TEST']]);
        }
        const key = Number(bindValue(binds.k0));
        return data(rows.filter(row => Number(row[0]) === key).map(row => [...row]));
      }
      if (sql.startsWith(`UPDATE ${unkeyed}`)) {
        assert.equal(binds.rid, rowId);
        return { rowsAffected: 1 };
      }
      if (sql.startsWith(`UPDATE ${qualified}`)) {
        assert.equal(options.autoCommit, false);
        const name = bindValue(binds.v1);
        assert.ok(!sql.includes(String(name)));
        if (name === 'FORCE_ERROR') throw Object.assign(new Error('ORA-02290: check constraint'), { code: 'ORA-02290' });
        const row = rows.find(item => Number(item[0]) === Number(bindValue(binds.k0)));
        if (!row) return { rowsAffected: 0 };
        for (const [key, bind] of Object.entries(binds)) {
          if (key.startsWith('v')) row[Number(key.slice(1))] = bindValue(bind);
        }
        return { rowsAffected: 1 };
      }
      if (sql.startsWith(`DELETE FROM ${qualified}`)) {
        assert.equal(options.autoCommit, false);
        const before = rows.length;
        rows = rows.filter(row => Number(row[0]) !== Number(bindValue(binds.k0)));
        return { rowsAffected: before - rows.length };
      }
      if (sql.startsWith(`INSERT INTO ${qualified}`)) {
        assert.equal(options.autoCommit, false);
        const row = Array.from<unknown>({ length: fields.length }).fill(null);
        for (const [key, bind] of Object.entries(binds)) {
          const value = bindValue(bind);
          row[Number(key.slice(1))] = key === 'v0' ? String(Number(value)) : value;
        }
        rows.push(row);
        return { rowsAffected: 1 };
      }
      return undefined;
    },
  };
}

export async function verifyGrid(window: BrowserWindow): Promise<void> {
  const rows = [['Tab\tA', 'línea\n2', 'una "comilla"', '\\N', null], ['extra', '']];
  assert.deepEqual(decodeTsv(encodeTsv(rows)), rows);
  assert.throws(() => decodeTsv('a\t"sin cerrar'));
  assert.deepEqual(simpleSelectTable('select * from "A"."B"'), { owner: 'A', name: 'B' });
  assert.equal(simpleSelectTable('select * from A join B on A.i=B.i'), undefined);
  assert.equal(simpleSelectTable('select sum(i) from A'), undefined);
  assert.deepEqual(lockedSelectTable(`select * from "HR"."EMPLOYEES" where id in (1, 2) and name='FOR UPDATE' for update nowait`), {
    table: { owner: 'HR', name: 'EMPLOYEES' }, predicate: "id in (1, 2) and name='FOR UPDATE'", lock: 'FOR UPDATE NOWAIT',
  });
  assert.deepEqual(lockedSelectTable('select * from employees c where c.id in (1, 2) for update'), {
    table: { name: 'EMPLOYEES' }, alias: 'c', predicate: 'c.id in (1, 2)', lock: 'FOR UPDATE',
  });
  assert.equal(lockedSelectTable('select * from employees "MiAlias" for update')?.alias, '"MiAlias"');
  assert.equal(lockedSelectTable('select * from A for update wait 12')?.lock, 'FOR UPDATE WAIT 12');
  assert.equal(lockedSelectTable('select * from A where id=1 order by id for update'), undefined);
  assert.equal(lockedSelectTable('select * from A where id=1 union select * from B for update'), undefined);
  assert.equal(lockedSelectTable('select * from A join B on A.i=B.i for update'), undefined);
  assert.equal(lockedSelectTable("select * from A where code='FOR UPDATE'"), undefined);
  assert.equal(quoteIdentifier('X"Y'), '"X""Y"');
  const driver: GridConstants = { OUT_FORMAT_OBJECT: 4002, OUT_FORMAT_ARRAY: 4001, BIND_IN: 3001, STRING: 1, CLOB: 2, BLOB: 3 };
  assert.equal(valueBind('number', 'v', '99999999999999999999999999999999999999', driver).bind.val,
    '+9.9999999999999999999999999999999999999E+37');
  assert.deepEqual(valueBind('blob', 'v', '00FF', driver).bind.val, Buffer.from([0, 255]));
  await window.webContents.executeJavaScript(`(${verifyTableIpc.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifyGridUi.toString()})()`);
  console.log('OK: AG Grid, TSV, tipos Oracle, PK, ROWID, cambios confirmados y reversión de lote');
}

async function verifyTableIpc(): Promise<void> {
  const api = window.sqlStudio!;
  const profiles = await api.connections.list();
  if (!profiles.ok) throw new Error(profiles.message);
  const profile = profiles.value.find(item => item.connected);
  if (!profile) throw new Error('Falta el perfil para probar la tabla');
  const ref = { owner: 'HR', name: 'EMPLOYEES' };
  const selected = await api.grid.open(profile.id, ref);
  if (!selected.ok) throw new Error(selected.message);
  const table = selected.value;
  if (table.identity !== 'PK' || table.rows[0].values[5] !== 'AA' || table.columns.length !== 6) {
    throw new Error('La grilla no preservó identidad o valores tipados');
  }
  const insert = { action: 'insert' as const, values: [
    { column: 0, value: '3' }, { column: 1, value: 'Nueva' }, { column: 2, value: '2026-12-04T17:35:20' },
    { column: 3, value: '2026-12-04T17:35:20.123' }, { column: 4, value: 'texto largo' }, { column: 5, value: '00EF' },
  ] };
  const update = { action: 'update' as const, row: table.rows[0].id, values: [{ column: 1, value: "O'Reilly" }] };
  const invalid = { action: 'update' as const, row: table.rows[1].id, values: [{ column: 1, value: 'FORCE_ERROR' }] };
  if ((await api.grid.apply(table.id, [update], false)).ok) throw new Error('La grilla aplicó una edición sin confirmación');
  if ((await api.grid.applyAndCommit(table.id, [update], false)).ok) throw new Error('La grilla confirmó una edición sin vista previa');
  const failed = await api.grid.applyAndCommit(table.id, [update, invalid], true);
  if (failed.ok || !failed.message.includes('ORA-02290')) throw new Error('El lote inválido no fue rechazado');
  const restored = await api.grid.open(profile.id, ref);
  if (!restored.ok || restored.value.rows[0].values[1] !== 'Ada') throw new Error('El lote fallido no revirtió la primera fila');

  const applied = await api.grid.apply(table.id, [update, insert, { action: 'delete', row: table.rows[1].id }], true);
  if (!applied.ok || applied.value !== 3) throw new Error(applied.ok ? 'Cantidad incorrecta' : applied.message);
  if ((await api.grid.apply(table.id, [update], true)).ok) throw new Error('Se reutilizó un lote ya aplicado');
  const latest = await api.grid.open(profile.id, ref);
  if (!latest.ok || latest.value.rows.length !== 2 || latest.value.rows[0].values[1] !== "O'Reilly"
    || latest.value.rows[1].values[3] !== '2026-12-04T17:35:20.123000000'
    || latest.value.rows[1].values[5] !== '00EF') throw new Error('Cambios o conversiones de tipos incompletos');
  const staleChange = await api.grid.apply(restored.value.id, [
    { action: 'update', row: restored.value.rows[0].id, values: [{ column: 1, value: 'stale' }] },
  ], true);
  if (staleChange.ok || !staleChange.message.includes('cambió')) throw new Error('No se detectó el conflicto de fila');

  const byRowid = await api.grid.open(profile.id, { owner: 'HR', name: 'NO_KEY' });
  if (!byRowid.ok || byRowid.value.identity !== 'ROWID') throw new Error('No se habilitó ROWID físico');
  const virtual = byRowid.value.columns.findIndex(column => column.name === 'UPPER_NAME');
  if (!byRowid.value.columns[1].writable || virtual < 0 || byRowid.value.columns[virtual].writable) {
    throw new Error('La grilla interpretó mal los indicadores NO y YES de VIRTUAL_COLUMN');
  }
  if ((await api.grid.apply(byRowid.value.id, [{ action: 'insert', values: [{ column: virtual, value: 'GRACE' }] }], true)).ok) {
    throw new Error('La grilla permitió insertar en una columna virtual');
  }
  const updated = await api.grid.apply(byRowid.value.id, [
    { action: 'update', row: byRowid.value.rows[0].id, values: [{ column: 1, value: 'ROWID actualizado' }] },
  ], true);
  if (!updated.ok || updated.value !== 1) throw new Error('No se aplicó la edición por ROWID');
  if ((await api.grid.open(profile.id, { owner: 'HR', name: 'DEMO_VIEW' })).ok) throw new Error('Se habilitó una vista para escribir');
}

async function verifyGridUi(): Promise<void> {
  const waitFor = async <T>(fn: () => T | null | false | undefined, error: string): Promise<T> => {
    const end = Date.now() + 3500;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(error);
  };
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => element.textContent?.trim() === name);
  (await waitFor(() => button('HR'), 'No se encontró el esquema de prueba')).click();
  (await waitFor(() => button('Tablas'), 'No se encontraron las tablas')).click();
  const table = await waitFor(() => document.querySelector<HTMLButtonElement>('button[aria-label="Acciones de EMPLOYEES"]'),
    'No abrió el explorador de tablas');
  table.click();
  (await waitFor(() => button('Editar datos de la tabla'), 'Falta la acción para editar')).click();
  (await waitFor(() => button('Desbloquear edición'), 'Falta el candado de la grilla')).click();
  await waitFor(() => document.querySelector('ag-grid-angular .ag-paging-panel'), 'No se dibujó la paginación de AG Grid');
  const header = await waitFor(() => document.querySelector<HTMLElement>('.ag-header-cell[col-id="field-1"] .ag-header-cell-text'),
    'No se generó la columna dinámica');
  if (header.textContent?.trim() !== 'NAME') throw new Error('Cabecera dinámica incorrecta');
  header.click();
  await waitFor(() => document.querySelector('.ag-header-cell[col-id="field-1"][aria-sort="ascending"]'),
    'La columna no respondió al ordenamiento');
  const nameCell = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.ag-cell[col-id="field-1"]')]
    .find(cell => cell.textContent?.trim() === "O'Reilly"), 'Falta el valor editable');
  nameCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  nameCell.click();
  (await waitFor(() => button('Copiar'), 'Falta la acción Copiar')).click();
  await waitFor(() => document.querySelector('.grid-status')?.textContent?.includes('Datos copiados'),
    'No se copió la celda seleccionada');
  const copiedCell = await window.sqlStudio!.grid.readClipboard();
  if (!copiedCell.ok || copiedCell.value !== "O'Reilly") throw new Error(`No se copió la celda seleccionada: ${copiedCell.ok ? JSON.stringify(copiedCell.value) : copiedCell.message}`);
  const clipboard = await window.sqlStudio!.grid.writeClipboard('Valor de Excel');
  if (!clipboard.ok) throw new Error(clipboard.message);
  const copied = await window.sqlStudio!.grid.readClipboard();
  if (!copied.ok || copied.value !== 'Valor de Excel') throw new Error('El portapapeles nativo no conservó el TSV');
  (await waitFor(() => button('Pegar'), 'Falta la acción Pegar')).click();
  await new Promise(resolve => setTimeout(resolve, 120));
  (await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => item.textContent?.includes('Previsualizar cambios') && !item.disabled),
    `El pegado no preparó cambios: ${document.querySelector('.grid-status')?.textContent ?? ''}`)).click();
  const editing = await waitFor(() => document.querySelector('dialog[open] .change-list'), 'Falta la vista previa');
  if (!editing.textContent?.includes("O'Reilly") || !editing.textContent.includes('Valor de Excel')) {
    throw new Error('La vista previa no mostró el antes y el después');
  }
  (await waitFor(() => button('Confirmar y aplicar'), 'Falta la confirmación del lote')).click();
  await waitFor(() => document.querySelector('.grid-status')?.textContent?.includes('1 cambio aplicado'),
    'La confirmación no aplicó el lote desde la grilla');
  (await waitFor(() => button('Agregar fila'), 'Falta la acción para insertar')).click();
  await waitFor(() => document.querySelectorAll('.ag-center-cols-container .ag-row').length >= 3,
    'No se agregó la fila local a la grilla');
}

export async function verifyLockedGrid(window: BrowserWindow): Promise<void> {
  await window.webContents.executeJavaScript(`(${verifyLockedIpc.toString()})()`);
  await window.webContents.executeJavaScript(`
    document.querySelector('button[aria-label="Añadir pestaña"]').click()
  `);
  await window.webContents.executeJavaScript(`
    new Promise(resolve => setTimeout(() => {
      document.querySelector('.monaco-editor textarea').focus();
      resolve();
    }, 50))
  `);
  await window.webContents.insertText('select * from employees c where c.ID IN (1) for update;');
  await window.webContents.executeJavaScript(`(${verifyLockedGridUi.toString()})()`);
  console.log('OK: FOR UPDATE con alias o sinónimo local, altas, bajas, actualización y pegado tabular en AG Grid');
}

async function verifyLockedIpc(): Promise<void> {
  const api = window.sqlStudio!;
  const profiles = await api.connections.list();
  const profile = profiles.ok && profiles.value.find(item => item.connected);
  if (!profile) throw new Error('Falta el perfil FOR UPDATE');
  const insertTarget = await api.execution.run(profile.id, crypto.randomUUID(),
    { text: 'SELECT * FROM no_key c WHERE c.ID >= 1 FOR UPDATE', firstLine: 1, mode: 'selection', cursor: 0 }, [], false);
  const initial = insertTarget.ok && insertTarget.value.statements[0]?.grid;
  if (!initial || !initial.truncated || initial.rows.length !== 200 || (await api.grid.expand(initial.id)).ok) {
    throw new Error('La vista previa FOR UPDATE perdió su límite o no exigió confirmación al ampliar');
  }
  const expanded = await api.grid.expand(initial.id, true);
  if (!expanded.ok || !expanded.value.streaming || expanded.value.identity !== 'ROWID') throw new Error('Falta el cursor editable por ROWID');
  const loaded = [...expanded.value.rows];
  let more = true;
  while (more && loaded.length < 500) {
    const page = await api.grid.more(expanded.value.id);
    if (!page.ok || page.value.rows.length > 100) throw new Error('No se recuperó el lote editable');
    loaded.push(...page.value.rows);
    more = page.value.more;
  }
  if (more || loaded.length !== 500 || loaded.some((row, index) => row.values[0] !== String(index + 1))) {
    throw new Error('La consulta editable omitió o duplicó filas al ampliar');
  }
  const rowidResult = await api.execution.run(profile.id, crypto.randomUUID(),
    { text: 'SELECT * FROM no_key c WHERE c.ID IN (1) FOR UPDATE', firstLine: 1, mode: 'selection', cursor: 0 }, [], false);
  const rowidGrid = rowidResult.ok && rowidResult.value.statements[0]?.grid;
  if (!rowidGrid || rowidGrid.identity !== 'ROWID' || rowidGrid.rows.length !== 1
    || !rowidGrid.columns.slice(0, 6).every(column => column.writable) || rowidGrid.columns[6]?.writable !== false) {
    throw new Error('FOR UPDATE con ROWID clasificó incorrectamente las columnas físicas y virtuales');
  }
  const remote = await api.execution.run(profile.id, crypto.randomUUID(),
    { text: 'SELECT * FROM remote_staff c WHERE c.ID IN (3) FOR UPDATE', firstLine: 1, mode: 'selection', cursor: 0 },
    [], false);
  if (!remote.ok || remote.value.statements[0]?.grid || !remote.value.statements[0]?.readOnlyReason) {
    throw new Error('Un sinónimo remoto debe conservar una vista previa de solo lectura');
  }
  const sql = 'SELECT * FROM staff c WHERE c.ID IN (:selectedId) FOR UPDATE NOWAIT';
  const result = await api.execution.run(profile.id, crypto.randomUUID(),
    { text: sql, firstLine: 1, mode: 'selection', cursor: 0 },
    [{ name: 'SELECTEDID', type: 'number', direction: 'in', value: 3 }], false);
  const grid = result.ok && result.value.statements[0]?.grid;
  if (!grid || grid.rows.length !== 1 || grid.rows[0].values[0] !== '3') {
    throw new Error('FOR UPDATE no conservó el filtro con binds');
  }
  const changes = [
    { action: 'delete' as const, row: grid.rows[0].id },
    { action: 'insert' as const, values: [{ column: 0, value: '4' }, { column: 1, value: 'Fuera del filtro' }] },
  ];
  if ((await api.grid.apply(grid.id, changes, false)).ok) throw new Error('Se omitió la confirmación');
  const applied = await api.grid.apply(grid.id, changes, true);
  if (!applied.ok || applied.value !== 2 || (await api.grid.apply(grid.id, changes, true)).ok) {
    throw new Error('Las altas y bajas fallaron o el lote se pudo repetir');
  }
  const refreshed = await api.grid.refresh(grid.id);
  if (!refreshed.ok || refreshed.value.rows.length) throw new Error('Al actualizar se perdió el filtro de FOR UPDATE');
}

async function verifyLockedGridUi(): Promise<void> {
  const byText = (selector: string, name: string) => [...document.querySelectorAll<HTMLButtonElement>(selector)]
    .find(button => button.textContent?.trim() === name);
  const gridRows = () => [...document.querySelectorAll('.ag-center-cols-container .ag-row')]
    .sort((left, right) => Number(left.getAttribute('row-index')) - Number(right.getAttribute('row-index')));
  const cell = (row: Element | undefined, index: number) => row?.querySelector<HTMLElement>(`[col-id="field-${index}"]`);
  const paste = async (tsv: string, message: string, target?: HTMLElement) => {
    const result = await window.sqlStudio!.grid.writeClipboard(tsv);
    if (!result.ok) throw new Error(result.message);
    const button = byText('.grid-tools button', 'Pegar');
    if (!button || button.disabled) throw new Error('Pegar no está habilitado en FOR UPDATE');
    if (target) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true, cancelable: true }));
    } else button.click();
    for (let attempt = 0; attempt < 120; attempt++) {
      if (document.querySelector('.grid-status')?.textContent?.includes(message)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Aviso de pegado inesperado: ${document.querySelector('.grid-status')?.textContent}`);
  };
  byText('.toolbar button', 'Ejecutar')?.click();
  for (let attempt = 0; attempt < 120; attempt++) {
    const add = byText('.grid-tools button', 'Agregar fila');
    const remove = byText('.grid-tools button', 'Eliminar');
    const unlock = byText('.grid-tools button', 'Desbloquear edición');
    if (add && remove && unlock && !unlock.disabled && document.querySelector('.grid-tools')?.textContent?.includes('FOR UPDATE')) {
      const saved = gridRows().length;
      if (!saved) continue;
      if (!add.disabled || !byText('.grid-tools button', 'Pegar')?.disabled) throw new Error('La grilla se abrió desbloqueada');
      unlock.click();
      await new Promise(resolve => setTimeout(resolve, 20));
      if (add.disabled) throw new Error('El candado no habilitó la edición');
      const idCell = cell(gridRows()[0], 0);
      if (!idCell) throw new Error('Falta la clave visible en FOR UPDATE');
      idCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      idCell.click();
      await paste('9\tNombre nuevo\t2026-12-10\t\t\t\tSobra', 'desde esa celda caben 6');
      await paste('9\tNombre nuevo', 'Columnas protegidas omitidas: ID');
      if (cell(gridRows()[0], 0)?.textContent !== '1' || cell(gridRows()[0], 1)?.textContent !== 'Nombre nuevo') {
        throw new Error('El pegado movió las columnas o cambió la clave protegida');
      }
      byText('.grid-tools button', 'Descartar')?.click();
      await new Promise(resolve => setTimeout(resolve, 80));
      const start = cell(gridRows()[0], 0);
      if (!start) throw new Error('Falta la primera celda para pegar sobre datos existentes');
      start.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      start.click();
      const mixed = ['9\tFila actualizada\t05/09/2016', ...Array.from({ length: 140 }, (_, index) => `${300 + index}\tFila ${index + 1}\t21/11/2016`)];
      await paste(mixed.join('\r\n'), '1 para actualizar y 140 para agregar', start);
      const pageSize = document.querySelector<HTMLSelectElement>('.grid-page-size select');
      const viewport = document.querySelector<HTMLElement>('.result-grid .ag-body-viewport');
      if (!pageSize || !viewport) throw new Error('Falta el selector de filas por página o la zona de desplazamiento');
      const choosePageSize = (label: string) => {
        const option = [...pageSize.options].find(item => item.textContent?.trim() === label);
        if (!option) throw new Error(`Falta la opción de paginación ${label}`);
        pageSize.value = option.value;
        pageSize.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const pagerVisible = () => !!document.querySelector('.result-grid .ag-paging-panel:not(.ag-hidden)');
      choosePageSize('Todas');
      for (let wait = 0; wait < 120 && pagerVisible(); wait++) await new Promise(resolve => setTimeout(resolve, 25));
      if (pagerVisible()) throw new Error('Todas mantuvo visible el paginador');
      viewport.scrollTop = viewport.scrollHeight;
      for (let wait = 0; wait < 120 && !viewport.querySelector('.ag-row[row-index="140"]'); wait++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const lastRow = viewport.querySelector('.ag-row[row-index="140"]');
      if (cell(lastRow ?? undefined, 1)?.textContent !== 'Fila 140' || gridRows().length >= 141) {
        throw new Error('Todas no permitió llegar a la última fila mediante desplazamiento virtual');
      }
      choosePageSize('20');
      for (let wait = 0; wait < 120 && !pagerVisible(); wait++) await new Promise(resolve => setTimeout(resolve, 25));
      if (!pagerVisible()) throw new Error('No volvió el paginador al elegir 20 filas');
      document.querySelector<HTMLButtonElement>('.toolbar [aria-label="Commit"]')?.click();
      for (let wait = 0; wait < 120 && !document.querySelector('dialog[open] .change-list > li'); wait++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const previewRows = [...document.querySelectorAll('dialog[open] .change-list > li')];
      if (previewRows.length !== 141 || !previewRows[0].textContent?.includes('Actualizar fila')
        || !previewRows[0].textContent?.includes('2016-09-05')
        || !previewRows.slice(1).every(row => row.textContent?.includes('Agregar fila'))
        || !previewRows[140].textContent?.includes('2016-11-21')) {
        throw new Error('La vista previa no separó las actualizaciones y altas del pegado mixto');
      }
      const applyAndCommit = byText('dialog[open] button', 'Aplicar y confirmar (COMMIT)');
      if (!applyAndCommit) throw new Error('El botón COMMIT no abrió la vista previa con confirmación');
      applyAndCommit.click();
      for (let wait = 0; wait < 120; wait++) {
        if (document.querySelector('.grid-status')?.textContent?.includes('141 cambios aplicados y confirmados')
          && !gridRows().length && unlock.disabled) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (!document.querySelector('.grid-status')?.textContent?.includes('141 cambios aplicados y confirmados')
        || gridRows().length || !unlock.disabled) {
        throw new Error(`No se confirmó el pegado mixto: ${document.querySelector('.grid-status')?.textContent}`);
      }
      byText('.grid-tools button', 'Actualizar')?.click();
      for (let wait = 0; wait < 120 && (gridRows().length !== saved || unlock.disabled); wait++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const originalName = cell(gridRows()[0], 1)?.textContent;
      if (originalName !== 'Fila actualizada' || cell(gridRows()[0], 0)?.textContent !== '1') {
        throw new Error('Actualizar no mostró el registro confirmado con su clave original');
      }
      unlock.click();
      await new Promise(resolve => setTimeout(resolve, 25));
      add.click();
      await new Promise(resolve => setTimeout(resolve, 100));
      if (gridRows().length !== saved + 1) {
        throw new Error('Agregar fila no añadió una fila local en FOR UPDATE');
      }
      const checkbox = document.querySelector<HTMLInputElement>('.ag-row[row-index="0"] input[type="checkbox"]');
      if (!checkbox) throw new Error('Falta la casilla de selección en la fila nueva');
      checkbox.click();
      await paste('71\t000123\t\r\n72\tDos\t2026-12-10\r\n', 'Pegado en 2 filas', checkbox);
      await new Promise(resolve => setTimeout(resolve, 80));
      const [first, second, original] = gridRows();
      if (gridRows().length !== saved + 2 || cell(first, 0)?.textContent !== '71'
        || cell(first, 1)?.textContent !== '000123' || cell(first, 2)?.textContent !== 'NULL'
        || cell(second, 0)?.textContent !== '72' || cell(second, 1)?.textContent !== 'Dos'
        || cell(second, 2)?.textContent !== '2026-12-10' || cell(original, 1)?.textContent !== originalName) {
        throw new Error(`Valores inesperados al pegar Excel: ${JSON.stringify(gridRows().map(row =>
          [0, 1, 2].map(index => cell(row, index)?.textContent)))}`);
      }
      const selectAll = document.querySelector<HTMLInputElement>('ag-grid-angular .ag-header input[type="checkbox"]');
      if (!selectAll) throw new Error('Faltan las casillas de selección en FOR UPDATE');
      selectAll.click();
      await new Promise(resolve => setTimeout(resolve, 80));
      if (remove.disabled) throw new Error('Eliminar no se habilitó al seleccionar las filas');
      remove.click();
      await new Promise(resolve => setTimeout(resolve, 80));
      const preview = [...document.querySelectorAll<HTMLButtonElement>('.grid-tools button')]
        .find(button => button.textContent?.includes('Previsualizar cambios'));
      if (preview?.disabled !== false) throw new Error('Eliminar no preparó la baja');
      const commit = byText('.grid-tools button', 'COMMIT');
      const rollback = byText('.grid-tools button', 'ROLLBACK');
      if (!commit || commit.disabled || !rollback || rollback.disabled) throw new Error('Faltan las acciones de transacción en la grilla');
      commit.click();
      await new Promise(resolve => setTimeout(resolve, 25));
      const cancel = byText('dialog[open] button', 'Cancelar');
      if (!cancel) throw new Error('COMMIT no presentó las ediciones pendientes de aplicar');
      cancel.click();
      const confirm = window.confirm;
      try { window.confirm = () => true; rollback.click(); } finally { window.confirm = confirm; }
      for (let wait = 0; wait < 120; wait++) {
        if (!gridRows().length && unlock.disabled && document.querySelector('.grid-status')?.textContent?.includes('ROLLBACK completado')) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (gridRows().length || !unlock.disabled || !document.querySelector('.grid-status')?.textContent?.includes('ROLLBACK completado')) {
        throw new Error(`ROLLBACK no limpió la vista de FOR UPDATE (${gridRows().length} filas, bloqueo ${unlock.disabled}): ${document.querySelector('.grid-status')?.textContent}`);
      }
      commit.click();
      for (let wait = 0; wait < 120; wait++) {
        if (document.querySelector('.grid-status')?.textContent?.includes('COMMIT completado')) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('COMMIT de la grilla no se completó');
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('La consulta FOR UPDATE sigue como solo lectura');
}
