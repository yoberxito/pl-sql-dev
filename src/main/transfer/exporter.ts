import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import type { CellType, TableRef } from '../../shared/grid';
import type { ExportData, ExportFormat } from '../../shared/transfer';
import type { SqlCell } from '../../shared/execution';
import { ConnectionError } from '../connections/validation';
import { quoteIdentifier, valueBind, type GridConstants } from '../grid/values';

export const extensions: Record<ExportFormat, string> = { xlsx: 'xlsx', csv: 'csv', json: 'json', insert: 'sql', create: 'sql' };

export async function saveExport(path: string, exportData: ExportData, driver: GridConstants): Promise<void> {
  if (extname(path).toLowerCase() !== `.${extensions[exportData.format]}`) {
    throw new ConnectionError(`Selecciona un destino .${extensions[exportData.format]}.`);
  }
  const data = await serializeExport(exportData, driver);
  const staged = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, data, { flag: 'wx', mode: 0o600 });
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true }).catch(() => undefined);
  }
}

export async function serializeExport(input: ExportData, driver: GridConstants): Promise<string | Uint8Array> {
  const headers = input.columns.map(column => column.name);
  if (input.format === 'json') return JSON.stringify({ columns: headers, rows: input.rows }, null, 2) + '\n';
  if (input.format === 'csv') {
    return '\ufeff' + [headers, ...input.rows].map(row => row.map(csv).join(',')).join('\r\n') + '\r\n';
  }
  if (input.format === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Resultados', { views: [{ state: 'frozen', ySplit: 1 }] });
    const header = sheet.addRow(headers);
    header.font = { bold: true };
    for (const cells of input.rows) {
      const row = sheet.addRow(cells);
      row.eachCell(cell => {
        if (typeof cell.value === 'string') cell.numFmt = '@';
      });
    }
    return new Uint8Array(await workbook.xlsx.writeBuffer());
  }

  const table = tableName(input.table);
  const columns = headers.map(sqlIdentifier);
  if (new Set(columns).size !== columns.length) throw new ConnectionError('Los scripts SQL requieren nombres de columna únicos.');
  const types = input.columns.map((column, index) => inferType(column.type, input.rows.map(row => row[index])));
  if (input.format === 'create') {
    const definitions = columns.map((name, index) => {
      const type = types[index];
      if (type !== 'text') return `  ${name} ${oracleType(type)}`;
      const size = Math.max(1, ...input.rows.map(row => Buffer.byteLength(String(row[index] ?? ''))));
      return `  ${name} VARCHAR2(${size} BYTE)`;
    });
    return `CREATE TABLE ${table} (\n${definitions.join(',\n')}\n);\n`;
  }
  if (!input.rows.length) throw new ConnectionError('No hay filas para generar INSERT.');
  return input.rows.map(row => {
    const blobs: Array<{ column: string; variable: string; hex: string }> = [];
    const values = row.map((cell, index) => {
      if (cell === null) return 'NULL';
      const type = types[index];
      const value = String(cell);
      if (type === 'number') {
        valueBind('number', 'v', value, driver);
        return value;
      }
      if (type === 'date' || type === 'timestamp') {
        const bound = valueBind(type, 'v', value, driver);
        return bound.expression.replace(':v', () => literal(String(bound.bind.val)));
      }
      if (type === 'blob') {
        const hex = value.toUpperCase();
        if (!/^(?:[A-F0-9]{2})*$/.test(hex)) throw new ConnectionError('El script contiene un BLOB que no está disponible completo.');
        if (hex.length <= 4000) return hex ? `TO_BLOB(HEXTORAW('${hex}'))` : 'EMPTY_BLOB()';
        blobs.push({ column: columns[index], variable: `b${index}`, hex });
        return 'EMPTY_BLOB()';
      }
      if (type === 'clob' && value === '') return 'EMPTY_CLOB()';
      const chunks = byteChunks(value).map(text => type === 'clob' ? `TO_CLOB(${literal(text)})` : literal(text));
      return chunks.join(' || ');
    });
    const insert = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.join(', ')})`;
    if (!blobs.length) return `${insert};`;
    const declarations = blobs.map(blob => `  ${blob.variable} BLOB;`).join('\n');
    const returning = `RETURNING ${blobs.map(blob => blob.column).join(', ')} INTO ${blobs.map(blob => blob.variable).join(', ')}`;
    const writes = blobs.flatMap(blob => (blob.hex.match(/.{1,4000}/g) ?? []).map(hex =>
      `  SYS.DBMS_LOB.WRITEAPPEND(${blob.variable}, ${hex.length / 2}, HEXTORAW('${hex}'));`));
    return `DECLARE\n${declarations}\nBEGIN\n  ${insert} ${returning};\n${writes.join('\n')}\nEND;\n/`;
  }).join('\n') + '\n';
}

function oracleType(type: CellType): string {
  switch (type) {
    case 'number': return 'NUMBER';
    case 'date': return 'DATE';
    case 'timestamp': return 'TIMESTAMP(9)';
    case 'blob': return 'BLOB';
    default: return 'CLOB';
  }
}

function inferType(requested: CellType | undefined, cells: SqlCell[]): CellType {
  const values = cells.filter(value => value !== null);
  if (requested === 'text' || requested === 'other' || !requested) {
    if (values.some(value => Buffer.byteLength(String(value)) > 4000)) return 'clob';
    if (!requested && values.length && values.every(value => typeof value === 'number')) return 'number';
    return 'text';
  }
  return requested;
}

function csv(value: SqlCell): string {
  if (value === null) return '\\N';
  if (typeof value !== 'string') return String(value);
  return `"${value.replaceAll('"', '""')}"`;
}

function sqlIdentifier(value: string): string {
  if (!value.trim() || Buffer.byteLength(value) > 128 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ConnectionError('Nombre inválido para un identificador Oracle.');
  }
  return quoteIdentifier(value);
}

function tableName(table?: TableRef): string {
  if (!table) throw new ConnectionError('Indica un nombre de tabla para el script SQL.');
  return table.owner ? `${sqlIdentifier(table.owner)}.${sqlIdentifier(table.name)}` : sqlIdentifier(table.name);
}

function literal(value: string): string {
  return value.split('&').map(part => `'${part.replaceAll("'", "''")}'`).join(' || CHR(38) || ');
}

function byteChunks(value: string): string[] {
  const chunks: string[] = [];
  let pending = '';
  let bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 1000) { chunks.push(pending); pending = ''; bytes = 0; }
    pending += character;
    bytes += size;
  }
  chunks.push(pending);
  return chunks;
}
