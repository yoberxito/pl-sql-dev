import { clipboard, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { GRID_CHANNELS, MAX_GRID_CHANGES, type CellChange, type RowChange, type TableRef } from '../../shared/grid';
import { ConnectionError, readFlag, readId } from '../connections/validation';
import { createIpcHandler } from '../ipc';
import type { TableEditor } from './table-editor';

const maxClipboard = 2 * 1024 * 1024;

export function registerGridIpc(
  editor: TableEditor,
  authorize: (event: IpcMainInvokeEvent) => BrowserWindow,
): void {
  const handle = createIpcHandler(authorize);
  handle(GRID_CHANNELS.open, 2, (_window, [profile, table]) => editor.open(readId(profile), ref(table)));
  handle(GRID_CHANNELS.refresh, 1, (_window, [grid]) => editor.refresh(readId(grid)));
  handle(GRID_CHANNELS.expand, 2, (_window, [grid, confirmed]) => editor.expand(readId(grid), readFlag(confirmed)));
  handle(GRID_CHANNELS.more, 1, (_window, [grid]) => editor.more(readId(grid)));
  handle(GRID_CHANNELS.closeResults, 1, (_window, [grid]) => editor.closeResults(readId(grid)));
  handle(GRID_CHANNELS.apply, 3, (_window, [grid, changes, confirmed]) => editor.apply(readId(grid), batch(changes), readFlag(confirmed)));
  handle(GRID_CHANNELS.applyAndCommit, 3, (_window, [grid, changes, confirmed]) =>
    editor.applyAndCommit(readId(grid), batch(changes), readFlag(confirmed)));
  handle(GRID_CHANNELS.readClipboard, 0, async () => clipboardText(await clipboard.readText()));
  handle(GRID_CHANNELS.writeClipboard, 1, (_window, [text]) => clipboard.writeText(clipboardText(text)));
}

function ref(input: unknown): TableRef {
  const record = object(input);
  return { name: identifier(record.name), owner: record.owner === undefined ? undefined : identifier(record.owner) };
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 128 || value.includes('\0')) {
    throw new ConnectionError('Nombre de tabla o esquema inválido.');
  }
  return value;
}

function batch(input: unknown): RowChange[] {
  if (!Array.isArray(input) || !input.length || input.length > MAX_GRID_CHANGES) {
    throw new ConnectionError(`Envía entre 1 y ${MAX_GRID_CHANGES} cambios por lote.`);
  }
  let bytes = 0;
  function cells(input: unknown): CellChange[] {
    if (!Array.isArray(input) || !input.length || input.length > 1000) {
      throw new ConnectionError('Incluye al menos una columna por cambio.');
    }
    return input.map(item => {
      const data = object(item);
      if (typeof data.column !== 'number' || !Number.isSafeInteger(data.column) || data.column < 0 || data.column > 999
        || (data.value !== null && typeof data.value !== 'string')) throw new ConnectionError('Celda inválida.');
      if (typeof data.value === 'string') {
        const size = Buffer.byteLength(data.value);
        bytes += size;
        if (size > 32767 || bytes > maxClipboard) throw new ConnectionError('Los datos exceden el límite del lote o de la celda.');
      }
      return { column: data.column, value: data.value };
    });
  }
  return input.map(item => {
    const data = object(item);
    if (data.action === 'insert') return { action: 'insert', values: cells(data.values) };
    if (data.action === 'update') return { action: 'update', row: readId(data.row), values: cells(data.values) };
    if (data.action === 'delete') return { action: 'delete', row: readId(data.row) };
    throw new ConnectionError('Operación de fila inválida.');
  });
}

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConnectionError('Solicitud de grilla inválida.');
  return input as Record<string, unknown>;
}

function clipboardText(input: unknown): string {
  if (typeof input !== 'string' || Buffer.byteLength(input) > maxClipboard) {
    throw new ConnectionError('El contenido del portapapeles supera 2 MiB.');
  }
  return input;
}
