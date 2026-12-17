import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import type { PlsqlRef } from '../shared/plsql';
import type { OracleBinds, OracleExecuteResult } from './connections/oracle-driver';
import { compileDefinition, definitionHeader } from './plsql/definition';
import * as queries from './plsql/queries';

export function createPlsqlFixture(owner: string) {
  const procedure = 'PROCEDURE DEMO_PROCEDURE';
  const body = new Map([
    ['PACKAGE', 'PACKAGE DEMO_PACKAGE AS PROCEDURE CALC; FUNCTION GET_VALUE RETURN NUMBER; END;'],
    ['PACKAGE BODY', 'PACKAGE BODY DEMO_PACKAGE AS\n  PROCEDURE PRIVATE_CALC IS BEGIN NULL; END;\n  PROCEDURE CALC IS BEGIN PRIVATE_CALC; END;\n  FUNCTION GET_VALUE RETURN NUMBER IS BEGIN RETURN 1; END;\nEND;'],
    ['PROCEDURE', procedure + '(P_IN IN VARCHAR2, P_OUT OUT NUMBER, P_COUNT IN OUT NUMBER) AS\nBEGIN\n  NULL;\nEND;'],
    ['FUNCTION', 'FUNCTION DEMO_FUNCTION(P_VALUE IN NUMBER) RETURN NUMBER IS BEGIN RETURN P_VALUE; END;'],
    ['TRIGGER', 'TRIGGER DEMO_TRIGGER BEFORE INSERT ON EMPLOYEES BEGIN NULL; END;'],
  ]);
  const argument = (id: number, name: string | null, position: number, type: string | null, direction: string, defaulted = 'N') =>
    ({ id, name, position, type, direction, defaulted, typeOwner: null });
  const oracleError = (code: string) => Object.assign(new Error(code), { code });
  let invalidBody: string | undefined;

  return <Row>(sql: string, binds: OracleBinds, autoCommit?: boolean): OracleExecuteResult<Row> | undefined => {
    const rows = (items: unknown[]): OracleExecuteResult<Row> => ({ rows: items as Row[] });
    if (Object.values(queries).some(query => query === sql)) {
      assert.equal(autoCommit, false);
      if (binds.owner !== owner || typeof binds.kind !== 'string') return rows([]);
      const name = binds.kind === 'PACKAGE BODY' ? 'DEMO_PACKAGE' : `DEMO_${binds.kind}`;
      const stored = binds.name === name ? body.get(binds.kind)
        : binds.name === 'INVALID_PACKAGE_TEST' && binds.kind === 'PACKAGE BODY' ? invalidBody : undefined;
      if (!stored) return rows([]);
      if (sql === queries.source) return rows(stored.split(/(?<=\n)/).map((text, index) => ({ line: index + 1, text })));
      const invalid = stored.includes('DIAGNOSTIC_TEST');
      if (sql === queries.status) return rows([{ status: invalid ? 'INVALID' : 'VALID' }]);
      if (sql === queries.errors) return rows(invalid ? [
        { line: 3, column: 5, severity: 'ERROR', message: 'PLS-00201: DIAGNOSTIC_TEST' },
        { line: 0, column: 0, severity: 'WARNING', message: 'PLW-06009: aviso de prueba' },
      ] : []);
      if (sql === queries.editionable) throw oracleError('ORA-00904');
      if (sql === queries.routines) return rows(binds.kind === 'PROCEDURE'
        ? [{ id: 1, name, overload: null }]
        : [{ id: 1, name: 'CALC', overload: null }, { id: 2, name: 'GET_VALUE', overload: null }]);
      if (binds.kind === 'FUNCTION') return rows([
        argument(1, null, 0, 'NUMBER', 'OUT'),
        argument(1, 'P_VALUE', 1, 'NUMBER', 'IN'),
      ]);
      return rows(binds.kind === 'PROCEDURE' ? [
        argument(1, 'P_IN', 1, 'VARCHAR2', 'IN'),
        argument(1, 'P_OUT', 2, 'NUMBER', 'OUT'),
        argument(1, 'P_COUNT', 3, 'NUMBER', 'IN/OUT'),
      ] : [argument(1, 'P_FLAG', 1, 'VARCHAR2', 'IN', 'Y'), argument(2, null, 0, 'NUMBER', 'OUT')]);
    }

    const ddl = sql.match(/^CREATE OR REPLACE PROCEDURE "([^"]+)"\."DEMO_PROCEDURE"([\s\S]*)$/);
    if (ddl) {
      assert.equal(autoCommit, false);
      assert.equal(ddl[1], owner);
      body.set('PROCEDURE', procedure + ddl[2]);
      if (ddl[2].includes('DIAGNOSTIC_TEST')) throw oracleError('ORA-24344');
      return {};
    }
    const packageBody = sql.match(/^CREATE OR REPLACE\s+PACKAGE BODY HR\.(DEMO_PACKAGE|INVALID_PACKAGE_TEST)([\s\S]*)$/i);
    if (packageBody) {
      assert.equal(autoCommit, false);
      const source = `PACKAGE BODY ${packageBody[1]}${packageBody[2]}`;
      if (packageBody[1] === 'INVALID_PACKAGE_TEST') {
        invalidBody = source;
        return { warning: oracleError('NJS-700') };
      }
      body.set('PACKAGE BODY', source);
      if (packageBody[2].includes('DIAGNOSTIC_TEST')) throw oracleError('ORA-24344');
      return {};
    }
    if (/^CREATE OR REPLACE PACKAGE HR\.NOT_VISIBLE\b/i.test(sql)) return { warning: oracleError('NJS-700') };
    if (sql.includes(`"${owner}"."DEMO_PROCEDURE"(`)) {
      assert.equal(autoCommit, false);
      assert.match(sql, /"P_IN" => v1, "P_OUT" => v2, "P_COUNT" => v3/);
      assert.deepEqual(Object.keys(binds), ['i1', 'o2', 'i3', 'o3']);
      assert.equal(typeof binds.i1 === 'object' && binds.i1?.val, "Texto ' con comillas");
      assert.ok(!sql.includes("Texto ' con comillas"));
      return { outBinds: { o2: '12345678901234567890', o3: '8' } };
    }
    if (sql.includes(`"${owner}"."DEMO_PACKAGE"."CALC"(`)) {
      assert.equal(autoCommit, false);
      assert.match(sql, /"CALC"\(\);/);
      assert.deepEqual(binds, {});
      return {};
    }
    return undefined;
  };
}

export async function verifyPlsql(window: BrowserWindow): Promise<void> {
  const ref: PlsqlRef = { owner: 'Mixed', name: 'Demo', kind: 'PACKAGE BODY' };
  const source = '/* cabecera */\nPACKAGE BODY "Demo" AS END;\n/';
  assert.equal(compileDefinition(source, ref, 'Y'), '/* cabecera */\nCREATE OR REPLACE EDITIONABLE PACKAGE BODY "Mixed"."Demo" AS END;');
  assert.ok(definitionHeader('PACKAGE BODY "Demo" WRAPPED\n123', ref).wrapped);
  assert.throws(() => compileDefinition(source + '\nDROP TABLE other;', ref), /una sola definición/);
  assert.throws(() => compileDefinition('PACKAGE BODY "Other"."Demo" AS END;', ref), /difiere/);

  await window.webContents.executeJavaScript(`(${verifyPlsqlIpc.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifyPlsqlEditor.toString()})('open')`);
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] });
  await window.webContents.insertText('PROCEDURE DEMO_PROCEDURE(P_IN IN VARCHAR2, P_OUT OUT NUMBER, P_COUNT IN OUT NUMBER) AS\nBEGIN\n  P_OUT := 12345678901234567890;\n  P_COUNT := P_COUNT + 1;\nEND;');
  await window.webContents.executeJavaScript(`(${verifyPlsqlEditor.toString()})('compile')`);
  await window.webContents.executeJavaScript(`(${verifyPackageTab.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifyScriptDiagnostics.toString()})()`);
  console.log('OK: ALL_SOURCE, compilación, ALL_ERRORS, navegación Monaco y ejecución PL/SQL con IN, OUT e IN OUT');
}

async function verifyScriptDiagnostics(): Promise<void> {
  const api = window.sqlStudio!;
  const profiles = await api.connections.list();
  const profile = profiles.ok && profiles.value.find(item => item.connected && item.username === 'HR');
  if (!profile) throw new Error('Falta la sesión para compilar el paquete de prueba');
  const job = crypto.randomUUID();
  const log: Array<import('../shared/execution').ExecutionLogEntry> = [];
  const unsubscribe = api.execution.onProgress(progress => {
    if (progress.job === job && progress.finished) log.push(progress.finished);
  });
  try {
    const text = [
      'CREATE OR REPLACE PACKAGE HR.DEMO_PACKAGE AS PROCEDURE CALC; END;', '/',
      'CREATE OR REPLACE PACKAGE BODY HR.DEMO_PACKAGE AS', 'PROCEDURE CALC IS BEGIN',
      '  DIAGNOSTIC_TEST;', 'END;', 'END;', '/',
    ].join('\n');
    const result = await api.execution.run(profile.id, job, { text, mode: 'script', cursor: 0, firstLine: 1 }, [], true);
    if (!result.ok || result.value.statements[0]?.status !== 'ok' || result.value.statements[1]?.status !== 'error'
      || result.value.statements[1].diagnostics?.[0]?.nearbyRoutine !== 'CALC') {
      throw new Error('No se conservaron los diagnósticos del paquete ejecutado como script');
    }
    if (log.length !== 2 || log[0].status !== 'ok' || log[1].diagnostics?.[0]?.nearbyRoutine !== 'CALC') {
      throw new Error('El registro en vivo no entregó por separado la especificación y el error del cuerpo');
    }
    const hidden = 'CREATE OR REPLACE PACKAGE HR.NOT_VISIBLE AS END;\n/\nSELECT 1 FROM dual;';
    const warning = await api.execution.run(profile.id, crypto.randomUUID(), { text: hidden, mode: 'script', cursor: 0, firstLine: 1 }, [], true);
    if (!warning.ok || warning.value.statements.length !== 1 || warning.value.statements[0].status !== 'error'
      || !warning.value.statements[0].message?.includes('NJS-700')) {
      throw new Error('La advertencia de compilación del driver no detuvo el script con diagnósticos no visibles');
    }
  } finally {
    unsubscribe();
  }
}

async function verifyPackageTab(): Promise<void> {
  const waitFor = async <T>(read: () => T | undefined | null | false, message: string): Promise<T> => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(message);
  };
  const button = (label: string, parent: ParentNode = document) =>
    [...parent.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
  const category = await waitFor(() => button('Paquetes'), 'Falta la categoría de paquetes');
  if (category.getAttribute('aria-expanded') !== 'true') category.click();
  (await waitFor(() => document.querySelector<HTMLButtonElement>('[aria-label="Acciones de DEMO_PACKAGE"]'), 'Falta el paquete')).click();
  (await waitFor(() => button('Editar especificación'), 'Falta la acción para editar el paquete')).click();
  const nav = await waitFor(() => document.querySelector<HTMLElement>('.plsql-bar .package-navigation'), 'Faltan secciones del paquete Oracle');
  const picker = await waitFor(() => nav.querySelector('select:not([disabled])') as HTMLSelectElement | null, 'Faltan las rutinas del paquete');
  const privateRoutine = [...picker.options].find(item => item.textContent?.includes('PRIVATE_CALC'));
  if (!privateRoutine || picker.querySelectorAll('optgroup').length !== 2) throw new Error('No se listaron las rutinas de ambos fuentes');
  picker.value = privateRoutine.value;
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => button('Cuerpo', nav)?.classList.contains('accent') && document.body.innerText.includes('Lín. 2, col. 1'),
    'La rutina privada no abrió el cuerpo en la línea esperada');
  if ([...document.querySelectorAll('.sql-tabs [role="tab"]')].filter(tab => tab.textContent?.includes('DEMO_PACKAGE')).length !== 1) {
    throw new Error('El paquete Oracle se repartió entre varias pestañas visibles');
  }
  button('Especificación', nav)?.click();
  await waitFor(() => button('Especificación', nav)?.classList.contains('accent'), 'No se pudo volver a la especificación');

  const catalog = document.querySelector('sql-studio-catalog')!;
  if (catalog.querySelector('[aria-label="Desglose de DEMO_PACKAGE"]')) throw new Error('Se mostró el desglose antes de expandir');
  (await waitFor(() => button('DEMO_PACKAGE', catalog), 'Falta el nodo del paquete')).click();
  const outline = await waitFor(() => catalog.querySelector('[aria-label="Desglose de DEMO_PACKAGE"]'), 'No se desplegó el paquete');
  const privateMember = await waitFor(() => button('PRIVATE_CALC', outline), 'No se listó la rutina privada');
  if (!button('GET_VALUE', outline) || !button('Especificación', outline) || !button('Cuerpo', outline)) {
    throw new Error('Faltan fuentes o funciones en el desglose del paquete');
  }
  privateMember.click();
  await waitFor(() => button('Cuerpo', nav)?.classList.contains('accent') && document.body.innerText.includes('Lín. 2, col. 3'),
    'El explorador no llevó al código de la rutina');

  const functions = await waitFor(() => button('Funciones', catalog), 'Falta la categoría de funciones');
  if (functions.getAttribute('aria-expanded') !== 'true') functions.click();
  (await waitFor(() => button('DEMO_FUNCTION', catalog), 'Falta la función independiente')).click();
  const independent = await waitFor(() => catalog.querySelector('[aria-label="Desglose de DEMO_FUNCTION"]'),
    'No se desplegó la función independiente');
  await waitFor(() => independent.textContent?.includes('P_VALUE') && independent.textContent.includes('Retorno'),
    'Faltan el parámetro y el retorno de la función');
  button('Código fuente', independent)?.click();
  await waitFor(() => document.querySelector('.tab.active')?.textContent?.includes('DEMO_FUNCTION'),
    'El explorador no abrió el código de la función');
}

async function verifyPlsqlIpc(): Promise<void> {
  const desktop = window.sqlStudio!;
  const list = await desktop.connections.list();
  const profile = list.ok && list.value.find(item => item.connected)?.id;
  if (!profile) throw new Error('Falta la conexión para PL/SQL');
  const api = desktop.plsql;
  const procedure = { owner: 'HR', name: 'DEMO_PROCEDURE', kind: 'PROCEDURE' } as const;
  const details = await api.routineDetails(profile, { ...procedure, kind: 'FUNCTION', name: 'DEMO_FUNCTION' });
  if (!details.ok || details.value.returnType !== 'NUMBER' || details.value.arguments[0]?.name !== 'P_VALUE') {
    throw new Error('ALL_ARGUMENTS no distinguió parámetros del retorno de una función');
  }
  for (const kind of ['PACKAGE', 'PACKAGE BODY', 'PROCEDURE', 'FUNCTION', 'TRIGGER'] as const) {
    const name = kind === 'PACKAGE BODY' ? 'DEMO_PACKAGE' : `DEMO_${kind}`;
    const loaded = await api.load(profile, { ...procedure, name, kind });
    if (!loaded.ok || !loaded.value.editable || !loaded.value.source.startsWith(kind) || loaded.value.status !== 'VALID') {
      throw new Error(`ALL_SOURCE no devolvió ${kind}`);
    }
  }
  const loaded = await api.load(profile, procedure);
  if (!loaded.ok) throw new Error(loaded.message);
  const { source, revision } = loaded.value;
  if ((await api.compile(profile, procedure, revision, source, false)).ok) throw new Error('Compilación sin confirmación');
  if ((await api.compile(profile, procedure, revision, source.replace('DEMO_PROCEDURE', 'OTHER'), true)).ok) {
    throw new Error('Se permitió compilar otro objeto');
  }
  const compiled = await api.compile(profile, procedure, revision, source.replace('NULL', 'DIAGNOSTIC_TEST'), true);
  if (!compiled.ok || compiled.value.object?.status !== 'INVALID' || compiled.value.object.diagnostics[0]?.column !== 5) {
    throw new Error(`Faltan diagnósticos de Oracle ${JSON.stringify(compiled)}`);
  }
  if ((await api.compile(profile, procedure, revision, source, true)).ok) throw new Error('Se permitió una revisión obsoleta');

  const pack = { owner: 'HR', name: 'DEMO_PACKAGE', kind: 'PACKAGE BODY' } as const;
  const routines = await api.routines(profile, pack);
  if (!routines.ok || routines.value.length !== 1 || routines.value[0].name !== 'CALC') throw new Error('Firmas de paquete incorrectas');
  const routine = routines.value[0];
  const values = [{ position: 1, value: null, useDefault: true }];
  if ((await api.invoke(profile, pack, routine.id, '0'.repeat(64), values)).ok) throw new Error('Se aceptó una firma obsoleta');
  const invoked = await api.invoke(profile, pack, routine.id, routine.signature, values);
  if (!invoked.ok || invoked.value.outputs.length) throw new Error('Falló la llamada con un parámetro predeterminado');
}

async function verifyPlsqlEditor(stage: 'open' | 'compile'): Promise<void> {
  const waitFor = async <T>(resolve: () => T | undefined | null | false, message: string): Promise<T> => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const result = resolve();
      if (result) return result;
      await new Promise(done => setTimeout(done, 30));
    }
    throw new Error(message);
  };
  const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find(item => item.textContent?.trim() === label && item.getClientRects().length > 0);
  if (stage === 'open') {
    const schema = await waitFor(() => button('HR'), 'Falta el esquema HR');
    if (schema.getAttribute('aria-expanded') !== 'true') schema.click();
    const branch = await waitFor(() => button('Procedimientos'), 'Falta la categoría Procedimientos');
    if (branch.getAttribute('aria-expanded') !== 'true') branch.click();
    const actions = await waitFor(() => document.querySelector<HTMLButtonElement>('[aria-label="Acciones de DEMO_PROCEDURE"]'), 'Falta el procedimiento');
    actions.click();
    (await waitFor(() => button('Editar código PL/SQL'), 'No aparece la opción de edición PL/SQL')).click();
    const diagnostic = await waitFor(() => document.querySelector<HTMLButtonElement>('.plsql-diagnostics .diagnostic'), 'Falta la lista de diagnósticos');
    diagnostic.click();
    await waitFor(() => document.body.innerText.includes('Lín. 3, col. 5'), 'Monaco no saltó al error');
    return;
  }
  await waitFor(() => document.querySelector('.tab.active .unsaved'), 'Monaco no registró la edición del fuente');
  (await waitFor(() => button('Compilar objeto'), 'Falta la opción para compilar')).click();
  (await waitFor(() => button('Confirmar y compilar'), 'Falta la confirmación DDL')).click();
  await waitFor(() => document.querySelector('.status-execution-state')?.textContent?.includes('33 % de etapas'),
    'No se mostró el avance por etapas durante la compilación');
  await waitFor(() => document.querySelector('.editor-status')?.textContent?.includes('VALID · 0 errores'), 'No se actualizó el estado de compilación');
  (await waitFor(() => button('Ejecutar procedimiento…'), 'Falta la opción para abrir el ejecutor')).click();
  for (const [position, value] of [[1, "Texto ' con comillas"], [3, '7']] as const) {
    const input = await waitFor(() => document.querySelector<HTMLInputElement>(`#plsql-value-${position}`), 'Falta un parámetro del procedimiento');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  (await waitFor(() => button('Ejecutar procedimiento'), 'Falta la acción de ejecución')).click();
  await waitFor(() => {
    const outputs = Array.from(document.querySelectorAll('dialog[open] dd')).map(item => item.textContent?.trim());
    return outputs.join() === '12345678901234567890,8';
  }, 'El ejecutor no mostró las salidas OUT e IN OUT');
  button('Cerrar')?.click();
}
