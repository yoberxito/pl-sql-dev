import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, type dialog } from 'electron';
import { readLegacyRendererLayout } from './legacy-renderer-layout';
import { SqlFiles } from './editor/files';

export function createEditorTestDialogs(directory: string): Pick<typeof dialog, 'showOpenDialog' | 'showSaveDialog'> {
  const source = join(directory, 'fixture.sql');
  writeFileSync(source, 'select e.employee_id from hr.employees e;');
  return {
    async showOpenDialog() { return { canceled: false, filePaths: [source] }; },
    async showSaveDialog() { return { canceled: false, filePath: join(directory, 'saved.sql') }; },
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
    assert.throws(() => files.save({ ...opened.file, id: '00000000-0000-0000-0000-000000000000' }, ''), /autorización/);
    const saved = files.save(opened.file, 'select 2 from dual;\r\n');
    assert.equal(readFileSync(path, 'utf8'), '\ufeffselect 2 from dual;\r\n');
    assert.throws(() => files.save(opened.file, opened.text), /cambió en disco/);
    assert.throws(() => files.saveAs(join(directory, 'script.txt'), 'select 1 from dual;'), /extensión/);
    files.remember({ activeId: 8, tabs: [{ file: saved, id: 8, dirty: true, text: 'draft', line: 2, column: 3 }] });
    const reopened = new SqlFiles(directory);
    assert.deepEqual(reopened.recover()?.tabs[0].file, saved);
    reopened.save(saved, 'select 3 from dual;');
    assert.equal(readFileSync(path, 'utf8'), '\ufeffselect 3 from dual;');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
