import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { TransferPicker } from './transfer/ipc';
import ExcelJS from 'exceljs';
import { readCsv } from './transfer/source';

export async function createTransferTestPicker(directory: string): Promise<TransferPicker> {
  const csv = join(directory, 'import-fixture.csv');
  const xlsx = join(directory, 'import-fixture.xlsx');
  await writeFile(csv, 'ID,NAME\r\n310,0007\r\n311,FAIL_ORACLE\r\ninvalid,0012\r\n');
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Auxiliar').addRow(['Otra hoja']);
  const sheet = workbook.addWorksheet('Datos');
  sheet.addRow(['ID', 'NAME']);
  sheet.addRow([320, '00009']);
  sheet.addRow([321, 7]).getCell(2).numFmt = '00000';
  const bulk = workbook.addWorksheet('Lotes');
  bulk.addRow(['ID', 'NAME']);
  for (let index = 0; index < 205; index++) bulk.addRow([400 + index, String(index).padStart(5, '0')]);
  await workbook.xlsx.writeFile(xlsx);
  let selected = 0;
  return {
    async showOpenDialog() { return { canceled: false, filePaths: [selected++ % 2 === 0 ? csv : xlsx] }; },
    async showSaveDialog(_window, options) {
      return { canceled: false, filePath: join(directory, basename(options?.defaultPath ?? 'resultados.csv')) };
    },
  };
}

export async function verifyTransfer(window: BrowserWindow, directory: string): Promise<void> {
  assert.throws(() => readCsv('nombre\n"sin cerrar', ','), /sin cerrar/);
  const parsed = readCsv('a;b\r\n0001;"dos\r\nlíneas"\r\n0002;\\N\r\n', ';');
  assert.deepEqual(parsed.rows.map(item => item.row), [1, 2, 4]);
  assert.equal(parsed.rows[1].values[0]?.text, '0001');
  assert.equal(parsed.rows[2].values[1], null);

  await window.webContents.executeJavaScript(`(${verifyTransferIpc.toString()})()`);
  const csv = await readFile(join(directory, 'resultados.csv'), 'utf8');
  assert.match(csv, /"0007"/);
  const json = JSON.parse(await readFile(join(directory, 'resultados.json'), 'utf8'));
  assert.deepEqual(json.rows, [['0007', null]]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(join(directory, 'resultados.xlsx'));
  const cell = book.worksheets[0].getCell('A2');
  assert.equal(cell.value, '0007');
  assert.equal(cell.numFmt, '@');
  assert.match(await readFile(join(directory, 'insert.sql'), 'utf8'), /VALUES \('0007', NULL\)/);
  assert.match(await readFile(join(directory, 'create-table.sql'), 'utf8'), /CREATE TABLE "DESTINO"/);
  await window.webContents.executeJavaScript(`(${verifyWizard.toString()})()`);
  await window.webContents.executeJavaScript(`(${verifySelectedExport.toString()})()`);
  const selected = JSON.parse(await readFile(join(directory, 'resultados.json'), 'utf8'));
  assert.equal(selected.rows.length, 1);
  assert.ok(selected.rows[0].includes('Valor de Excel'));
  console.log('OK: CSV, Excel y ceros iniciales, mapeo, validación, executeMany, reporte, transacciones y cinco exportaciones');
}

async function verifyTransferIpc(): Promise<void> {
  const desktop = window.sqlStudio!;
  const api = desktop.transfer;
  const list = await desktop.connections.list();
  const profile = list.ok && list.value.find(item => item.connected)?.id;
  if (!profile) throw new Error('Falta el perfil para importar');
  const table = { owner: 'HR', name: 'EMPLOYEES' };
  const csv = await api.open(',');
  if (!csv.ok || !csv.value) throw new Error('No abrió el CSV');
  const first = { file: csv.value.id, profile, sheet: 'CSV', header: true, table,
    mapping: [{ column: 'ID', source: 0 }, { column: 'NAME', source: 1 }] };
  const inspected = await api.target(profile, table);
  if (!inspected.ok || inspected.value.columns[0]?.type !== 'number') throw new Error('No cargó el metadato destino');
  const withVirtual = await api.target(profile, { owner: table.owner, name: 'NO_KEY' });
  if (!withVirtual.ok || !withVirtual.value.columns.some(column => column.name === 'NAME')
    || withVirtual.value.columns.some(column => column.name === 'UPPER_NAME')) {
    throw new Error('La importación interpretó mal los indicadores NO y YES de VIRTUAL_COLUMN');
  }
  const source = await api.sheet(first.file, first.sheet, true);
  if (!source.ok || source.value.samples[0]?.values[1] !== '0007') throw new Error('El lector CSV perdió ceros iniciales');
  const checked = await api.preview(first);
  if (!checked.ok || checked.value.valid !== 2 || checked.value.invalid !== 1 || checked.value.errors[0]?.row !== 4) {
    throw new Error('La validación no identificó la línea inválida');
  }
  if ((await api.apply(checked.value.id, 'valid', false)).ok) throw new Error('Se aplicó sin confirmar');
  const atomic = await api.apply(checked.value.id, 'atomic', true);
  if (!atomic.ok || atomic.value.applied !== 0) throw new Error('Se ejecutó el modo atómico con datos inválidos');
  const partial = await api.apply(checked.value.id, 'valid', true);
  if (!partial.ok || partial.value.applied !== 1 || partial.value.failed !== 1 || partial.value.errors.at(-1)?.row !== 3) {
    throw new Error('No se informó el offset Oracle ni el resultado del lote');
  }

  const excel = await api.open(',');
  if (!excel.ok || !excel.value || excel.value.sheets.join() !== 'Auxiliar,Datos,Lotes') throw new Error('No se listaron las hojas XLSX');
  const second = await api.preview({ ...first, file: excel.value.id, sheet: 'Datos' });
  if (!second.ok || second.value.samples[0]?.values[1] !== '00009' || second.value.samples[1]?.values[1] !== '00007') {
    throw new Error('El XLSX perdió ceros de texto o del formato 00000');
  }
  const success = await api.apply(second.value.id, 'atomic', true);
  if (!success.ok || success.value.applied !== 2) throw new Error('No se aplicaron las filas XLSX');

  const batch = await api.preview({ ...first, file: excel.value.id, sheet: 'Lotes' });
  if (!batch.ok || batch.value.valid !== 205) throw new Error('No se preparó una importación multilote');
  const processed = await api.apply(batch.value.id, 'atomic', true);
  if (!processed.ok || processed.value.applied !== 205) throw new Error('No se acumularon todos los lotes');
  const precheck = await api.preview({ ...first, header: true, mapping: [{ column: 'NAME', source: 1 }] });
  if (!precheck.ok || precheck.value.invalid) throw new Error('No se preparó el lote para comprobar el SAVEPOINT');
  const rollback = await api.apply(precheck.value.id, 'atomic', true);
  if (!rollback.ok || !rollback.value.rolledBack || rollback.value.applied !== 0 || rollback.value.failed !== 1) {
    throw new Error('No se revirtió el lote atómico con un error Oracle');
  }

  const columns = [{ name: 'CODE', type: 'text' as const }, { name: 'OTHER' }];
  for (const format of ['csv', 'xlsx', 'json', 'insert', 'create'] as const) {
    const saved = await api.save({ format, columns, rows: [['0007', null]], table: { name: 'DESTINO' } });
    if (!saved.ok || !saved.value) throw new Error(`No se guardó ${format}`);
  }
}

async function verifyWizard(): Promise<void> {
  const waitFor = async <T>(condition: () => T | undefined | null | false, message: string): Promise<T> => {
    const limit = Date.now() + 3500;
    while (Date.now() < limit) {
      const result = condition();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(message);
  };
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => element.textContent?.trim() === label && !element.matches(':disabled'));
  (await waitFor(() => document.querySelector<HTMLButtonElement>('button[aria-label="Acciones de EMPLOYEES"]'),
    'No se encontró la tabla en el catálogo')).click();
  (await waitFor(() => button('Importar registros…'), 'No se encontró el asistente')).click();
  (await waitFor(() => button('Elegir archivo'), 'No aparece el selector de archivo')).click();
  await waitFor(() => document.querySelector('dialog[open] .table-box')?.textContent?.includes('0007'),
    'No se mostró la vista previa CSV con ceros');
  (await waitFor(() => button('Validar y previsualizar'), 'No se mostró el mapeo')).click();
  await waitFor(() => document.querySelector('dialog[open]')?.textContent?.includes('2 válidas'),
    'La validación del asistente no mostró el resultado');
  button('Cerrar')?.click();
}

async function verifySelectedExport(): Promise<void> {
  const waitFor = async <T>(condition: () => T | undefined | null | false, message: string): Promise<T> => {
    const limit = Date.now() + 3500;
    while (Date.now() < limit) {
      const value = condition();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(message);
  };
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => element.textContent?.trim() === label && !element.matches(':disabled'));
  const row = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.ag-row')]
    .find(element => element.textContent?.includes('Valor de Excel')), 'No se encontró una fila exportable');
  const id = row.getAttribute('row-id');
  const checkbox = [...document.querySelectorAll<HTMLElement>('.ag-row')]
    .filter(element => element.getAttribute('row-id') === id)
    .map(element => element.querySelector<HTMLInputElement>('input[type="checkbox"]')).find(Boolean);
  if (!checkbox) throw new Error('Falta la selección de filas de la grilla');
  checkbox.click();
  await new Promise(resolve => setTimeout(resolve, 60));
  (await waitFor(() => button('Exportar…'), 'Falta el menú de exportación')).click();
  const format = await waitFor(() => document.querySelector<HTMLSelectElement>('dialog[open] select[name="format"]'),
    'No abrió el diálogo de exportación');
  if (document.querySelector<HTMLSelectElement>('dialog[open] select[name="scope"]')?.value !== 'selected') {
    throw new Error('El diálogo no detectó las filas seleccionadas');
  }
  format.value = 'json';
  format.dispatchEvent(new Event('change', { bubbles: true }));
  (await waitFor(() => button('Guardar exportación'), 'Falta la opción para guardar')).click();
  await waitFor(() => document.querySelector('.grid-status')?.textContent?.includes('Exportación guardada'),
    'No se guardó la selección de la grilla');
}
