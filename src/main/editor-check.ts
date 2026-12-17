import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, type dialog } from 'electron';
import { readLegacyRendererLayout } from './legacy-renderer-layout';
import { SqlFiles } from './editor/files';
import { packageDeclarations, packageExecutionText, packageRoutines } from '../renderer/app/editor/package-file';
import { programTemplates } from '../renderer/app/editor/oracle-templates';
import { WORKSPACE_EXTENSION } from '../shared/editor';
import { splitScript } from './execution/script';

const packageFixture = [
  'PACKAGE "Demo" AS',
  '  PROCEDURE CALC;',
  "  marker CONSTANT VARCHAR2(100) := q'[PROCEDURE FAKE]';",
  'END;', '/',
  'PACKAGE BODY "Demo" AS',
  '  -- definición del paquete',
  '  PROCEDURE INTERNAL_CALL IS BEGIN NULL; END;',
  '  PROCEDURE CALC IS BEGIN INTERNAL_CALL; END;',
  'END;', '/', '',
].join('\n');

export function createEditorTestDialogs(directory: string): Pick<typeof dialog, 'showOpenDialog' | 'showSaveDialog'> {
  const source = join(directory, 'fixture.sql');
  const packagePath = join(directory, 'fixture.pck');
  const failedPackagePath = join(directory, 'invalid.pck');
  const workspace = join(directory, `prueba.${WORKSPACE_EXTENSION}`);
  writeFileSync(source, 'select e.employee_id from hr.employees e;');
  writeFileSync(packagePath, Buffer.from(packageFixture, 'latin1'));
  writeFileSync(failedPackagePath, [
    'PACKAGE HR.INVALID_PACKAGE_TEST AS PROCEDURE CALC; END;', '/',
    'CREATE OR REPLACE', 'PACKAGE BODY HR.INVALID_PACKAGE_TEST AS', 'PROCEDURE CALC IS BEGIN',
    '    DIAGNOSTIC_TEST;', 'END;', 'END;', '/', 'SELECT 1 FROM dual;',
  ].join('\n'));
  const inputs = [source, packagePath, failedPackagePath];
  let next = 0;
  return {
    async showOpenDialog(_window, options?: Electron.OpenDialogOptions) {
      const path = options?.filters?.[0]?.extensions.includes(WORKSPACE_EXTENSION) ? workspace : inputs[Math.min(next++, inputs.length - 1)];
      return { canceled: false, filePaths: [path] };
    },
    async showSaveDialog(_window, options?: Electron.SaveDialogOptions) {
      const path = options?.filters?.[0]?.extensions.includes(WORKSPACE_EXTENSION) ? workspace : join(directory, 'saved.sql');
      return { canceled: false, filePath: path };
    },
  };
}

export async function verifyEditor(window: BrowserWindow): Promise<void> {
  verifyFiles();
  await verifyLegacyLayout(window);
  await window.webContents.executeJavaScript(`(${exerciseEditor.toString()})()`);
  await window.webContents.executeJavaScript("document.querySelector('.monaco-editor textarea.inputarea').focus()");
  await window.webContents.insertText('select e.employee_id from hr.employees e where e.');
  await window.webContents.executeJavaScript(`(${verifyMonacoSuggestions.toString()})()`);
  await window.loadURL(window.webContents.getURL());
  await window.webContents.executeJavaScript(`(${verifyRecoveredEditor.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifyLocalPackage.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifyFileMenu.toString()})()`);
  console.log('OK: Monaco, formato, búsqueda, reemplazo, metadatos, atajos, archivos y recuperación');
}

async function verifyLegacyLayout(window: BrowserWindow): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'sql-studio-legacy-check-'));
  const source = new BrowserWindow({
    show: false, webPreferences: { session: window.webContents.session, sandbox: true },
  });
  try {
    const path = join(directory, 'old-index.html');
    writeFileSync(path, '<!doctype html><title>Legacy layout</title>');
    await source.loadFile(path);
    await source.webContents.executeJavaScript("localStorage.setItem('sql-studio.workspace.v1', '{\"theme\":\"light\"}')");
    assert.equal(await readLegacyRendererLayout(window.webContents.session, directory), '{"theme":"light"}');
    assert.equal(await readLegacyRendererLayout(window.webContents.session, directory), undefined);
  } finally {
    source.destroy();
    rmSync(directory, { recursive: true, force: true });
  }
}

function verifyFiles(): void {
  const directory = mkdtempSync(join(tmpdir(), 'sql-studio-files-'));
  try {
    const files = new SqlFiles(directory);
    const path = join(directory, 'script.sql');
    writeFileSync(path, '\ufeffselect 1 from dual;\r\n');
    const opened = files.open(path);
    assert.equal(opened.text, 'select 1 from dual;\r\n');
    assert.equal(files.recent()[0]?.name, 'script.sql');
    assert.throws(() => files.openRecent(path), /autorización/);
    assert.throws(() => files.save({ ...opened.file, id: '00000000-0000-0000-0000-000000000000' }, ''), /autorización/);
    const saved = files.save(opened.file, 'select 2 from dual;\r\n');
    assert.equal(readFileSync(path, 'utf8'), '\ufeffselect 2 from dual;\r\n');
    assert.throws(() => files.save(opened.file, opened.text), /cambió en disco/);
    assert.throws(() => files.saveAs(join(directory, 'script.txt'), 'select 1 from dual;'), /extensión/);
    files.remember({ activeId: 8, tabs: [{ file: saved, id: 8, dirty: true, text: 'draft', line: 2, column: 3 }] });
    const reopened = new SqlFiles(directory);
    assert.deepEqual(reopened.recover()?.tabs[0].file, saved);
    assert.deepEqual(reopened.openRecent(saved.id).file, saved);
    reopened.save(saved, 'select 3 from dual;');
    assert.equal(readFileSync(path, 'utf8'), '\ufeffselect 3 from dual;');
    const workspace = join(directory, 'ensayo.sqlwork');
    files.saveWorkspace(workspace, { activeId: 8, tabs: [{ file: saved, id: 8, dirty: false, text: 'draft', line: 2, column: 3 }] });
    assert.deepEqual(files.openWorkspace(workspace), {
      activeId: 8, tabs: [{ suggestedName: 'script.sql', id: 8, dirty: true, text: 'draft', line: 2, column: 3 }],
    });
    writeFileSync(workspace, '{"version":3}');
    assert.throws(() => files.openWorkspace(workspace), /versión incompatible/);
    const packagePath = join(directory, 'script.PCK');
    writeFileSync(packagePath, Buffer.from(packageFixture, 'latin1'));
    const openedPackage = files.open(packagePath);
    assert.equal(openedPackage.text, packageFixture);
    const sections = packageDeclarations(openedPackage.text);
    assert.deepEqual(sections.map(part => part.kind), ['spec', 'body']);
    assert.deepEqual(packageRoutines(openedPackage.text).map(item => item.name), ['CALC', 'INTERNAL_CALL', 'CALC']);
    const source = packageExecutionText(openedPackage.text, sections[1].offset + 8);
    const statements = splitScript(source.text);
    assert.deepEqual(statements.map(item => item.implicitCommit), [true, true]);
    assert.match(statements[1].text, /^CREATE OR REPLACE PACKAGE BODY/);
    assert.ok(source.text.slice(source.cursor).startsWith('BODY'));
    const updated = packageFixture.replace('definición', 'edición');
    const savedPackage = files.save(openedPackage.file, updated);
    assert.deepEqual(readFileSync(packagePath), Buffer.from(updated, 'latin1'));
    const utf16 = join(directory, 'utf16.pck');
    writeFileSync(utf16, Buffer.from('\ufeff' + packageFixture, 'utf16le'));
    assert.equal(files.open(utf16).text, packageFixture);
    assert.equal(files.saveAs(join(directory, 'copy.pck'), updated).name, 'copy.pck');
    files.remember({ activeId: 9, tabs: [{ file: savedPackage, id: 9, dirty: false, text: updated, line: 6, column: 1 }] });
    assert.deepEqual(new SqlFiles(directory).recover()?.tabs[0].file, savedPackage);
    assert.equal(files.recent()[0]?.name, 'copy.pck');
    files.openRecent(openedPackage.file.id);
    assert.equal(new SqlFiles(directory).recent()[0]?.name, 'script.PCK');
    rmSync(packagePath);
    assert.throws(() => files.openRecent(openedPackage.file.id), /ubicación autorizada/);

    const java = programTemplates.find(template => template.name === 'fuente_java.sql')!;
    const sql = splitScript(`${java.sql}\nSELECT 1 FROM dual;`);
    assert.deepEqual(sql.map(statement => statement.verb), ['CREATE', 'SELECT']);
    assert.match(sql[0].text, /return "Hola desde Oracle";/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyLocalPackage(): Promise<void> {
  const waitFor = async <T>(read: () => T | undefined | null | false, message: string): Promise<T> => {
    for (let attempt = 0; attempt < 160; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(message);
  };
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, cancelable: true }));
  const picker = await waitFor(() => document.querySelector<HTMLSelectElement>('.package-navigation select'), 'No se abrió el .pck local');
  const count = document.querySelectorAll('.sql-tabs [role="tab"]').length;
  const section = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.package-navigation button')]
    .find(item => item.textContent?.trim() === label);
  section('Cuerpo')?.click();
  await waitFor(() => document.body.innerText.includes('Lín. 6, col. 1'), 'Cuerpo no navegó a la definición local');
  section('Especificación')?.click();
  await waitFor(() => document.body.innerText.includes('Lín. 1, col. 1'), 'Especificación no navegó a la definición local');
  const routine = [...picker.options].find(item => item.textContent?.includes('INTERNAL_CALL'));
  if (!routine || [...picker.options].some(item => item.textContent?.includes('FAKE'))) throw new Error('Índice de rutinas .pck incorrecto');
  picker.value = routine.value;
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => document.body.innerText.includes('Lín. 8, col. 1'), 'El desplegable no navegó a la rutina');
  if (document.querySelectorAll('.sql-tabs [role="tab"]').length !== count) throw new Error('Cambiar de sección abrió otra pestaña');
  const script = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('.toolbar .run');
    return button && !button.disabled && button;
  }, 'No se habilitó Compilar paquete para el .pck');
  script.click();
  const submit = await waitFor(() => document.querySelector<HTMLButtonElement>('dialog.execution-dialog[open] button[type="submit"]'),
    'La ejecución del .pck no pidió confirmar el DDL');
  if (!document.querySelector('dialog.execution-dialog[open] .ddl-warning')?.textContent?.includes('1, 6')) {
    throw new Error('La confirmación no incluyó las dos partes del paquete');
  }
  submit.click();
  await waitFor(() => document.body.innerText.includes('2 completadas o intentadas'), 'El script del paquete no ejecutó las dos definiciones');

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, cancelable: true }));
  await waitFor(() => document.querySelector('.tab.active')?.textContent?.includes('invalid.pck'), 'No abrió el paquete con errores');
  script.click();
  (await waitFor(() => document.querySelector<HTMLButtonElement>('dialog.execution-dialog[open] button[type="submit"]'),
    'No se pidió confirmación para compilar el paquete con errores')).click();
  await waitFor(() => document.querySelector('.execution-stopped')?.textContent?.includes('1'),
    'La compilación no mostró las sentencias omitidas después del error');
  const entries = [...document.querySelectorAll('.execution-log > li')];
  if (entries.length !== 2 || !entries[0].textContent?.includes('Especificación') || !entries[1].textContent?.includes('DIAGNOSTIC_TEST')) {
    throw new Error('Se esperaba una especificación correcta seguida por el error del cuerpo');
  }
  (await waitFor(() => document.querySelector<HTMLButtonElement>('.statement-diagnostics .diagnostic-location'),
    'Falta el enlace a la línea de compilación')).click();
  await waitFor(() => document.body.innerText.includes('Lín. 6, col. 5'), 'El diagnóstico no saltó a la línea en el archivo completo');
}

async function verifyFileMenu(): Promise<void> {
  const waitFor = async <T>(read: () => T | undefined | null | false, message: string): Promise<T> => {
    for (let attempt = 0; attempt < 160; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(message);
  };
  const button = (selector: string, label: string) => [...document.querySelectorAll<HTMLButtonElement>(selector)]
    .find(item => item.textContent?.trim().startsWith(label));
  const openMenu = async (label: string) => {
    const item = await waitFor(() => button('[role="menuitem"]', label), `Falta ${label} en Archivo`);
    item.click();
  };
  const archive = button('nav button', 'Archivo')!;
  archive.click();
  await openMenu('Nuevo');
  await openMenu('Programa');
  await openMenu('Paquete completo');
  await waitFor(() => document.querySelector('.tab.active')?.textContent?.includes('paquete.pck')
    && document.querySelector('.package-navigation')?.textContent?.includes('Especificación'), 'La plantilla no creó un paquete navegable');
  archive.click();
  await openMenu('Archivos recientes');
  await openMenu('saved.sql');
  await waitFor(() => document.querySelector('.tab.active')?.textContent?.includes('saved.sql'), 'Archivos recientes no reabrió el SQL autorizado');
  const count = document.querySelectorAll('.sql-tabs [role="tab"]').length;
  archive.click();
  await openMenu('Plan de trabajo');
  await openMenu('Guardar plan de trabajo');
  await waitFor(() => document.querySelector('.editor-status')?.textContent?.includes('prueba.sqlwork'), 'No se guardó el plan de trabajo');
  archive.click();
  await openMenu('Plan de trabajo');
  await openMenu('Abrir plan de trabajo');
  await waitFor(() => document.querySelectorAll('.sql-tabs [role="tab"]').length === count * 2, 'El plan no recuperó las pestañas como copias');
}

async function exerciseEditor(): Promise<void> {
  const waitFor = async <T>(condition: () => T | undefined | null | false | Promise<T | undefined | null | false>, error: string): Promise<T> => {
    const deadline = Date.now() + 3500;
    for (;;) {
      const value = await condition();
      if (value) return value;
      if (Date.now() >= deadline) throw new Error(error);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const press = (key: string, shiftKey = false): void => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey, cancelable: true }));
  };
  const button = (name: string, parent: ParentNode = document) =>
    [...parent.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim().startsWith(name));
  const desktop = window.sqlStudio!;
  const profiles = await desktop.connections.list();
  if (!profiles.ok) throw new Error(profiles.message);
  const hr = profiles.value.find(profile => profile.connected);
  if (!hr) throw new Error('Falta una sesión para autocompletar');
  const tables = await desktop.catalog.complete(hr.id, { prefix: 'EMP', owner: 'HR' });
  const columns = await desktop.catalog.complete(hr.id, { prefix: 'EMP', owner: 'HR', table: 'EMPLOYEES' });
  if (!tables.ok || tables.value[0]?.name !== 'EMPLOYEES'
    || !columns.ok || columns.value[0]?.name !== 'EMPLOYEE_ID') throw new Error('Autocompletado de metadatos incompleto');

  press('o');
  await waitFor(() => button('fixture.sql'), 'No se abrió el archivo SQL');
  if (!document.querySelector('.monaco-editor .line-numbers')) throw new Error('Monaco no muestra números de línea');
  press('f');
  await waitFor(() => document.querySelector('.monaco-editor .find-widget.visible'), 'No se abrió la búsqueda de Monaco');
  press('h');
  await waitFor(() => document.querySelector('.monaco-editor .find-widget.replaceToggled'),
    'No se abrió el reemplazo de Monaco');
  press('f', true);
  await waitFor(async () => {
    const result = await desktop.editor.recover();
    return result.ok && result.value?.tabs.some(tab => tab.file?.name === 'fixture.sql' && tab.text.startsWith('SELECT'));
  }, 'No se formateó SQL con el dialecto Oracle');

  press('s', true);
  await waitFor(() => button('saved.sql'), 'Guardar como no actualizó la pestaña');
  const edit = button('Edición');
  if (!edit) throw new Error('Falta el menú Edición');
  edit.click();
  (await waitFor(() => button('Atajos de teclado', document.querySelector('[role="menu"]') ?? document),
    'No se abrió la configuración de atajos')).click();
  const input = await waitFor(() => document.querySelector<HTMLInputElement>('dialog[open] input'),
    'No se mostró el formulario de atajos');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
  button('Guardar atajos', document.querySelector('dialog[open]')!)!.click();
  const size = document.querySelectorAll('.sql-tabs [role="tab"]').length;
  press('n');
  if (document.querySelectorAll('.sql-tabs [role="tab"]').length !== size) throw new Error('El atajo anterior siguió activo');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, altKey: true, cancelable: true }));
  await waitFor(() => document.querySelectorAll('.sql-tabs [role="tab"]').length === size + 1, 'El nuevo atajo no abrió una pestaña');
  await waitFor(async () => {
    const result = await desktop.editor.recover();
    return result.ok && result.value?.tabs.length === size + 1;
  }, 'No se registró el borrador antes de recargar');
}

async function verifyRecoveredEditor(): Promise<void> {
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    if ([...document.querySelectorAll('.sql-tabs [role="tab"]')].some(tab => tab.textContent?.includes('saved.sql'))
      && localStorage.getItem('sql-studio.editor-shortcuts.v1')?.includes('Mod+Alt+B')) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Las pestañas o los atajos no se recuperaron al reiniciar el renderer');
}

async function verifyMonacoSuggestions(): Promise<void> {
  const editor = document.querySelector<HTMLTextAreaElement>('.monaco-editor textarea.inputarea');
  editor?.focus();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, cancelable: true }));
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    const widget = document.querySelector('.suggest-widget.visible');
    if (widget?.textContent?.includes('EMPLOYEE_ID') && widget.textContent.includes('Columna')) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Monaco no mostró columnas para el alias SQL');
}
