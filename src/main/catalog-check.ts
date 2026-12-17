import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { OBJECT_KINDS, type CatalogObject } from '../shared/catalog';
import type { OracleBinds, OracleDriver, OracleExecuteOptions, OracleSession } from './connections/oracle-driver';
import { createGridFixture } from './grid-check';
import { createPlsqlFixture } from './plsql-check';
import { createToolsFixture } from './tools-check';
import { executionFixture } from './execution-check';
import * as queries from './catalog/queries';

export function createCatalogTestDriver(outFormat: number): OracleDriver {
  let thin = true;
  return {
    get thin() { return thin; },
    initOracleClient() { thin = false; },
    async getConnection(options) {
      const data = fixtureObjects(options.user);
      let closed = false;
      let executing = false;
      const execution = executionFixture();
      const grid = createGridFixture(options.user);
      const plsql = createPlsqlFixture(options.user);
      const tools = createToolsFixture(options.user);
      const session: OracleSession = {
        async execute<Row>(sql: string, binds: OracleBinds, options: OracleExecuteOptions) {
          assert.ok(!closed && !executing);
          executing = true;
          try {
            const tool = tools<Row>(sql, binds, options.autoCommit);
            if (tool) return tool;
            if (/^CREATE OR REPLACE PROCEDURE\s/i.test(sql)) await new Promise(resolve => setTimeout(resolve, 300));
            const compiled = plsql<Row>(sql, binds, options.autoCommit);
            if (compiled) return compiled;
            const edited = grid.execute<Row>(sql, binds, options);
            if (edited) return edited;
            if (options.outFormat !== outFormat) return await execution.execute<Row>(sql, binds, options);
            await new Promise(resolve => setTimeout(resolve, 15));
            const rows = fixtureRows(data, sql, binds);
            return { rows: rows.slice(0, options.maxRows) as Row[] };
          } finally {
            executing = false;
          }
        },
        async executeMany(sql, binds, options) {
          assert.equal(options.autoCommit, false);
          assert.equal(options.batchErrors, true);
          assert.ok(binds.length <= 200);
          assert.ok(sql.startsWith('INSERT INTO "HR"."EMPLOYEES"'));
          const batchErrors = binds.flatMap((row, offset) => Object.values(row).includes('FAIL_ORACLE')
            ? [{ offset, code: 'ORA-02290', message: 'ORA-02290: restricción de prueba' }] : []);
          const text = binds.flatMap(row => Object.values(row)).filter(value => typeof value === 'string' && /^0/.test(value));
          assert.ok(text.some(value => /^0[0-9]+$/.test(String(value))));
          return { rowsAffected: binds.length - batchErrors.length, batchErrors };
        },
        commit: execution.commit, rollback: execution.rollback, break: execution.break,
        async close() {
          assert.ok(!executing);
          closed = true;
        },
      };
      return session;
    },
  };
}

function fixtureObjects(owner: string): CatalogObject[] {
  return [
    ...OBJECT_KINDS.map(kind => ({
      owner, kind, name: kind === 'TABLE' ? 'EMPLOYEES' : `DEMO_${kind}`, status: 'VALID',
    })),
    ...Array.from({ length: 60 }, (_, index) => ({
      owner, kind: 'TABLE' as const, name: `TABLE_${String(index + 1).padStart(2, '0')}`, status: 'VALID',
    })),
  ];
}

function fixtureRows(data: CatalogObject[], sql: string, binds: OracleBinds): unknown[] {
  if (sql === queries.paginate(queries.schemas)) {
    return fixturePage([{ owner: data[0].owner }], binds);
  }
  if (sql === queries.paginate(queries.objects)) {
    return fixturePage(data.filter(row => row.owner === binds.owner && row.kind === binds.kind), binds);
  }
  if (sql === queries.paginate(queries.search)) {
    assert.equal(typeof binds.term, 'string');
    return fixturePage(data.filter(row => row.name.includes(String(binds.term).toUpperCase())), binds);
  }
  if (sql === queries.objectInfo) {
    return data.filter(row => row.owner === binds.owner && row.name === binds.name && row.kind === binds.kind);
  }
  if (sql === queries.columns) {
    return [{
      name: 'EMPLOYEE_ID', dataType: 'NUMBER', typeOwner: null, length: 22, charLength: null,
      charSemantics: null, precision: 6, scale: 0, nullable: 'N',
    }];
  }
  if (sql === queries.constraints) {
    return [{
      name: 'EMPLOYEES_PK', type: 'P', status: 'ENABLED', column: 'EMPLOYEE_ID',
      referencedOwner: null, referencedTable: null, referencedKey: null, referencedColumn: null,
    }, {
      name: 'EMPLOYEES_DEPT_FK', type: 'R', status: 'ENABLED', column: 'DEPARTMENT_ID',
      referencedOwner: binds.owner, referencedTable: 'DEPARTMENTS', referencedKey: 'DEPARTMENTS_PK', referencedColumn: 'ID',
    }];
  }
  if (sql === queries.tableIndexes || sql === queries.indexDetails) {
    return [{
      owner: binds.owner, name: 'EMPLOYEES_PK', tableOwner: binds.owner,
      tableName: 'EMPLOYEES', type: 'NORMAL', uniqueness: 'UNIQUE', column: 'EMPLOYEE_ID', direction: 'ASC',
    }];
  }
  if (sql === queries.completionTables) {
    return data.filter(row => ['TABLE', 'VIEW'].includes(row.kind)
      && (!binds.owner || row.owner === binds.owner)
      && row.name.startsWith(String(binds.prefix).toUpperCase()));
  }
  if (sql === queries.completionColumns) {
    return binds.tableName === 'EMPLOYEES' && 'EMPLOYEE_ID'.startsWith(String(binds.prefix).toUpperCase())
      ? [{ name: 'EMPLOYEE_ID', owner: binds.owner || 'HR', kind: 'COLUMN' }] : [];
  }
  if (sql === queries.ddl) {
    if (binds.kind === 'VIEW') throw { code: 'ORA-31603', message: 'Detalle que no debe salir por IPC' };
    const text = 'CREATE TABLE "HR"."EMPLOYEES" ("EMPLOYEE_ID" NUMBER(6))';
    return [{ ddl: { length: text.length, async getData() { return text; }, async close() {} } }];
  }
  assert.fail('La consulta del catálogo no pertenece al diccionario previsto');
}

function fixturePage<T>(rows: T[], binds: OracleBinds): Array<T & { catalogRow: number }> {
  return rows.slice(Number(binds.pageStart), Number(binds.upperBound)).map((row, index) => ({
    ...row, catalogRow: Number(binds.pageStart) + index + 1,
  }));
}

export async function verifyCatalog(window: BrowserWindow): Promise<void> {
  assert.ok(queries.paginate(queries.search).includes('ROWNUM <= :upperBound'));
  assert.ok(!queries.paginate(queries.search).includes('FETCH NEXT'));
  await window.webContents.executeJavaScript(`(${createSessionsAndCheckIpc.toString()})()`);
  await window.loadURL(window.webContents.getURL());
  await window.webContents.executeJavaScript(`(${exerciseCatalog.toString()})()`);
  console.log('OK: esquemas, paginación, búsqueda, descripción, DDL, permisos y sesiones del catálogo');
}

async function createSessionsAndCheckIpc(): Promise<void> {
  const desktop = window.sqlStudio!;
  const profile = {
    name: 'Oracle HR', host: 'localhost', port: 1521, target: 'service' as const,
    sid: '', serviceName: 'XE', username: 'HR', clientDirectory: '', rememberPassword: false,
  };
  const saved = await desktop.connections.save(profile);
  if (!saved.ok) throw new Error(saved.message);
  const [hr] = saved.value;
  const disconnected = await desktop.catalog.schemas(hr.id, 0);
  if (disconnected.ok) throw new Error('El catálogo no comprobó la sesión');
  const connected = await desktop.connections.connect(hr.id, 'synthetic');
  if (!connected.ok) throw new Error(connected.message);
  const second = await desktop.connections.save({ ...profile, name: 'Oracle SALES', username: 'SALES' });
  if (!second.ok) throw new Error(second.message);
  const sales = second.value[1];
  const salesConnected = await desktop.connections.connect(sales.id, 'synthetic');
  if (!salesConnected.ok) throw new Error(salesConnected.message);

  const invalid = await desktop.catalog.objects(hr.id, 'HR', 'GRANT' as 'TABLE', 0);
  if (invalid.ok) throw new Error('El IPC aceptó un tipo libre');
  const offset = await desktop.catalog.schemas(hr.id, -1);
  if (offset.ok) throw new Error('El IPC aceptó una página inválida');

  const [first, other, search] = await Promise.all([
    desktop.catalog.objects(hr.id, 'HR', 'TABLE', 0),
    desktop.catalog.schemas(sales.id, 0),
    desktop.catalog.search(hr.id, "%_'() TABLE", 0),
  ]);
  if (!first.ok || first.value.items.length !== 60 || first.value.nextOffset !== 60
    || 'catalogRow' in first.value.items[0]) throw new Error('Paginación incorrecta');
  if (!other.ok || other.value.items.join() !== 'SALES') throw new Error('Sesiones de catálogo cruzadas');
  if (!search.ok || search.value.items.length) throw new Error('El término de búsqueda no fue literal');

  const rest = await desktop.catalog.objects(hr.id, 'HR', 'TABLE', 60);
  if (!rest.ok || rest.value.items[0]?.name !== 'TABLE_60' || rest.value.nextOffset !== null) {
    throw new Error('Falló la última página');
  }
  const denied = await desktop.catalog.ddl(hr.id, { owner: 'HR', name: 'DEMO_VIEW', kind: 'VIEW' });
  if (denied.ok || !denied.message.includes('ORA-31603') || denied.message.includes('Detalle que')) {
    throw new Error('El error de permisos no se tradujo de forma segura');
  }
  const pending = desktop.catalog.describe(sales.id, { owner: 'SALES', name: 'EMPLOYEES', kind: 'TABLE' });
  const closing = desktop.connections.disconnect(sales.id);
  if (!(await pending).ok || !(await closing).ok || (await desktop.catalog.schemas(sales.id, 0)).ok) {
    throw new Error('El cierre interrumpió una consulta de catálogo o dejó la sesión disponible');
  }
}

async function exerciseCatalog(): Promise<void> {
  const waitFor = async <T>(check: () => T | undefined | null | false, message: string): Promise<T> => {
    const deadline = Date.now() + 3000;
    for (;;) {
      const result = check();
      if (result) return result;
      if (Date.now() > deadline) throw new Error(message);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const button = (text: string, parent: ParentNode = document): HTMLButtonElement | undefined =>
    [...parent.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text);
  const catalog = await waitFor(() => document.querySelector('sql-studio-catalog'), 'El explorador no se montó');
  const schema = await waitFor(() => button('HR', catalog), 'No cargó el esquema activo');
  schema.click();
  const tables = await waitFor(() => button('Tablas', catalog), 'No se mostraron las categorías');
  if (button('EMPLOYEES', catalog)) throw new Error('Se cargaron objetos antes de expandir la categoría');
  tables.click();
  const employee = await waitFor(() => button('EMPLOYEES', catalog), 'No se cargó la tabla');
  employee.click();
  await waitFor(() => document.querySelector('dialog[open] #columns-heading'), 'No se abrió la descripción');
  const description = document.querySelector('dialog[open]')?.textContent ?? '';
  if (!description.includes('NUMBER(6, 0)') || !description.includes('EMPLOYEES_PK')
    || !description.includes('Índices')) throw new Error('Descripción incompleta');
  button('Cerrar', document.querySelector('dialog[open]')!)!.click();

  employee.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  (await waitFor(() => button('Diagrama de relaciones…', document.querySelector('[role="menu"]') ?? document),
    'Falta el diagrama en el menú de la tabla')).click();
  await waitFor(() => document.querySelector('.relation-diagram')?.textContent?.includes('HR.DEPARTMENTS'),
    'El diagrama no mostró la tabla referenciada');
  button('Cerrar', document.querySelector('dialog[open]')!)!.click();

  employee.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const action = await waitFor(() => button('Generar DDL', document.querySelector('[role="menu"]') ?? document),
    'No se abrió el menú contextual');
  action.click();
  const ddl = await waitFor(() => document.querySelector<HTMLTextAreaElement>('dialog[open] textarea'),
    'No se mostró el DDL');
  if (!ddl.value.includes('CREATE TABLE')) throw new Error('El DDL difiere del texto de Oracle');
  button('Abrir en editor SQL', document.querySelector('dialog[open]')!)!.click();
  await waitFor(() => document.querySelector('.monaco-editor .view-lines')?.textContent?.replaceAll('\u00a0', ' ').includes('CREATE TABLE'),
    'No se abrió el DDL en Monaco');

  const input = catalog.querySelector<HTMLInputElement>('input[type="search"]')!;
  input.value = 'DEMO_VIEW';
  input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => catalog.querySelector('[aria-label="Resultados de búsqueda"] .object-name'),
    'La búsqueda no mostró resultados');
  const refresh = catalog.querySelector<HTMLButtonElement>('[aria-label="Actualizar objetos"]')!;
  refresh.click();
  await waitFor(() => catalog.querySelector('[aria-label="Resultados de búsqueda"] .object-name'),
    'La actualización no volvió a consultar la búsqueda');
}
