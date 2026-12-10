import { dialog, type BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions, type OpenDialogReturnValue, type SaveDialogOptions, type SaveDialogReturnValue } from 'electron';
import { TRANSFER_CHANNELS, type CsvDelimiter, type ExportData, type ExportFormat, type ImportRequest } from '../../shared/transfer';
import type { CellType, TableRef } from '../../shared/grid';
import { ConnectionError, readFlag, readId } from '../connections/validation';
import type { GridConstants } from '../grid/values';
import { createIpcHandler } from '../ipc';
import { extensions, saveExport } from './exporter';
import type { TableImporter } from './importer';
import type { ImportFiles } from './source';

export interface TransferPicker {
  showOpenDialog(window: BrowserWindow, options: OpenDialogOptions): Promise<OpenDialogReturnValue>;
  showSaveDialog(window: BrowserWindow, options: SaveDialogOptions): Promise<SaveDialogReturnValue>;
}

export function registerTransferIpc(
  files: ImportFiles, importer: TableImporter, driver: GridConstants,
  authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
  picker: TransferPicker = dialog,
): void {
  const handle = createIpcHandler(authorize);
  handle(TRANSFER_CHANNELS.open, 1, async (window, [separator]) => {
    const delimiter = readDelimiter(separator);
    const selected = await picker.showOpenDialog(window, {
      title: 'Importar registros', properties: ['openFile'], filters: [{ name: 'Excel o CSV', extensions: ['xlsx', 'csv'] }],
    });
    const path = selected.filePaths[0];
    return selected.canceled || !path ? null : files.open(path, delimiter);
  });
  handle(TRANSFER_CHANNELS.sheet, 3, (_window, [file, sheet, header]) =>
    files.describe(readId(file), name(sheet), readBoolean(header)));
  handle(TRANSFER_CHANNELS.target, 2, (_window, [profile, table]) => importer.target(readId(profile), ref(table)));
  handle(TRANSFER_CHANNELS.preview, 1, (_window, [input]) => importer.preview(request(input)));
  handle(TRANSFER_CHANNELS.apply, 3, (_window, [id, policy, confirmed]) => {
    if (policy !== 'valid' && policy !== 'atomic') throw new ConnectionError('Modo transaccional inválido.');
    return importer.apply(readId(id), policy, readFlag(confirmed));
  });
  handle(TRANSFER_CHANNELS.save, 1, async (window, [input]) => {
    const data = exportData(input);
    const extension = extensions[data.format];
    const selected = await picker.showSaveDialog(window, {
      title: 'Exportar registros',
      defaultPath: `${data.format === 'create' ? 'create-table' : data.format === 'insert' ? 'insert' : 'resultados'}.${extension}`,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (selected.canceled || !selected.filePath) return false;
    await saveExport(selected.filePath, data, driver);
    return true;
  });
}

function readDelimiter(value: unknown): CsvDelimiter {
  if (value !== ',' && value !== ';' && value !== '\t') throw new ConnectionError('Delimitador CSV inválido.');
  return value;
}

function readBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ConnectionError('Opción de encabezado inválida.');
  return value;
}

function request(value: unknown): ImportRequest {
  const input = object(value);
  if (!Array.isArray(input.mapping) || !input.mapping.length || input.mapping.length > 128) {
    throw new ConnectionError('Mapea al menos una columna.');
  }
  return {
    file: readId(input.file), profile: readId(input.profile), sheet: name(input.sheet),
    header: readBoolean(input.header), table: ref(input.table), mapping: input.mapping.map(item => {
      const mapping = object(item);
      if (typeof mapping.source !== 'number' || !Number.isInteger(mapping.source) || mapping.source < 0 || mapping.source > 127) {
        throw new ConnectionError('Columna de origen inválida.');
      }
      return { column: name(mapping.column), source: mapping.source };
    }),
  };
}

function exportData(value: unknown): ExportData {
  const input = object(value);
  if (typeof input.format !== 'string' || !Object.hasOwn(extensions, input.format)) throw new ConnectionError('Formato de exportación inválido.');
  if (!Array.isArray(input.columns) || !input.columns.length || input.columns.length > 1000
    || !Array.isArray(input.rows) || input.rows.length > 10_000) throw new ConnectionError('La exportación supera el límite de filas o columnas.');
  const kinds: CellType[] = ['text', 'number', 'date', 'timestamp', 'clob', 'blob', 'other'];
  const columns = input.columns.map(item => {
    const column = object(item);
    const type = kinds.find(kind => kind === column.type);
    if (typeof column.name !== 'string' || column.name.length > 512 || (column.type !== undefined && !type)) {
      throw new ConnectionError('Columna de exportación inválida.');
    }
    return { name: column.name, type };
  });
  let bytes = 0;
  let cells = 0;
  const rows = input.rows.map(row => {
    if (!Array.isArray(row) || row.length !== columns.length) throw new ConnectionError('Fila de exportación inválida.');
    cells += row.length;
    if (cells > 1_000_000) throw new ConnectionError('La exportación supera un millón de celdas.');
    return row.map(cell => {
      if (typeof cell === 'string') {
        bytes += Buffer.byteLength(cell);
        if (bytes > 8 * 1024 * 1024 || cell.length > 32767) throw new ConnectionError('Los datos de exportación exceden el límite.');
      } else if (cell !== null && typeof cell !== 'boolean' && (typeof cell !== 'number' || !Number.isFinite(cell))) {
        throw new ConnectionError('Valor de exportación inválido.');
      }
      return cell;
    });
  });
  return { format: input.format as ExportFormat, table: input.table === undefined ? undefined : ref(input.table), columns, rows };
}

function ref(value: unknown): TableRef {
  const table = object(value);
  return { name: name(table.name), owner: table.owner === undefined ? undefined : name(table.owner) };
}

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ConnectionError('Nombre de hoja, tabla o columna inválido.');
  }
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionError('Solicitud de transferencia inválida.');
  return value as Record<string, unknown>;
}
