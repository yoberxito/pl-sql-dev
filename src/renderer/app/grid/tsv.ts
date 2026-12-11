import type { SqlCell } from '../../../shared/execution';
import { MAX_GRID_CHANGES, type CellType, type TableValue } from '../../../shared/grid';

const nullToken = '\\N';

export function pastedValue(value: TableValue, type: CellType): TableValue {
  if (value === null || value === '') return null;
  if (type === 'date') {
    const date = /^(\d{2})\/(\d{2})\/(\d{4})([T ]\d{2}:\d{2}:\d{2})?$/.exec(value.trim());
    if (date) return `${date[3]}-${date[2]}-${date[1]}${date[4] ?? ''}`;
  }
  return value;
}

export function encodeTsv(rows: SqlCell[][]): string {
  return rows.map(row => row.map(value => {
    if (value === null) return nullToken;
    const text = String(value);
    return /[\t\r\n"]/.test(text) || text === nullToken ? `"${text.replaceAll('"', '""')}"` : text;
  }).join('\t')).join('\r\n');
}

export function decodeTsv(input: string): Array<Array<string | null>> {
  if (input.length > 2 * 1024 * 1024) throw new Error('El portapapeles supera 2 MiB.');
  const rows: Array<Array<string | null>> = [];
  let row: Array<string | null> = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  let closed = false;
  const field = () => {
    row.push(wasQuoted || value !== nullToken ? value : null);
    if (row.length > 1000) throw new Error('El portapapeles contiene demasiadas columnas.');
    value = '';
    wasQuoted = closed = false;
  };
  const line = () => {
    field();
    rows.push(row);
    if (rows.length > MAX_GRID_CHANGES) throw new Error(`El portapapeles admite hasta ${MAX_GRID_CHANGES} filas.`);
    row = [];
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else value += char;
    } else if (char === '\t') field();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      line();
    } else if (closed) throw new Error('El portapapeles contiene celdas entrecomilladas inválidas.');
    else if (char === '"' && !value) quoted = wasQuoted = true;
    else value += char;
  }
  if (quoted) throw new Error('El portapapeles contiene una celda sin cerrar.');
  if (row.length || value || wasQuoted || !rows.length) line();
  return rows;
}
