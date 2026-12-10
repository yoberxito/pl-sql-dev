import type { SqlCell } from '../../../shared/execution';

const nullToken = '\\N';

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
    if (rows.length > 200) throw new Error('El portapapeles admite hasta 200 filas.');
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
