import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { basename, extname } from 'node:path';
import ExcelJS from 'exceljs';
import type { CsvDelimiter, ImportFile, SourceSheet } from '../../shared/transfer';
import { ConnectionError } from '../connections/validation';

export interface SourceCell { text: string; raw: string; error?: string }
export interface SourceRow { row: number; values: Array<SourceCell | null> }
export interface Sheet { name: string; rows: SourceRow[]; width: number }

const maxInput = 8 * 1024 * 1024;
const maxExpanded = 64 * 1024 * 1024;
const maxRows = 50_001;
const maxColumns = 128;

export class ImportFiles {
  private readonly files = new Map<string, Sheet[]>();

  async open(path: string, delimiter: CsvDelimiter): Promise<ImportFile> {
    const extension = extname(path).toLowerCase();
    const info = await stat(path);
    if (!info.isFile() || info.size > maxInput || !['.csv', '.xlsx'].includes(extension)) {
      throw new ConnectionError('Selecciona un CSV o XLSX de hasta 8 MiB.');
    }
    const bytes = await readFile(path);
    if (bytes.length > maxInput) throw new ConnectionError('El archivo supera 8 MiB.');
    const sheets = extension === '.csv' ? [readCsv(utf8(bytes), delimiter)] : await readWorkbook(bytes);
    if (!sheets.length) throw new ConnectionError('El archivo no contiene hojas.');
    const id = randomUUID();
    if (this.files.size >= 3) this.files.delete(this.files.keys().next().value!);
    this.files.set(id, sheets);
    return { id, name: basename(path), sheets: sheets.map(sheet => sheet.name) };
  }

  get(file: string, sheet: string): Sheet {
    const found = this.files.get(file)?.find(item => item.name === sheet);
    if (!found) throw new ConnectionError('Selecciona el archivo o la hoja de nuevo.');
    return found;
  }

  describe(file: string, sheet: string, header: boolean): SourceSheet {
    const { rows, width } = this.get(file, sheet);
    return {
      columns: Array.from({ length: width }, (_, index) =>
        (header ? rows[0]?.values[index]?.text.trim().slice(0, 120) : '') || `Columna ${index + 1}`),
      count: Math.max(0, rows.length - Number(header)),
      samples: rows.slice(Number(header), Number(header) + 12).map(({ row, values }) => ({
        row, values: values.map(value => value?.error ?? value?.text.slice(0, 500) ?? null),
      })),
    };
  }
}

function utf8(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ConnectionError('Guarda el CSV con codificación UTF-8.');
  }
}

export function readCsv(text: string, delimiter: CsvDelimiter): Sheet {
  const rows: SourceRow[] = [];
  let values: Array<SourceCell | null> = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  let closed = false;
  let line = 1;
  let recordLine = 1;
  let width = 0;
  let totalCells = 0;
  const finishField = () => {
    if (values.length >= maxColumns) throw new ConnectionError('El CSV supera 128 columnas.');
    values.push(!wasQuoted && value === '\\N' ? null : { raw: value, text: value });
    value = '';
    wasQuoted = closed = false;
  };
  const finishRow = () => {
    const explicit = wasQuoted || values.length > 0 || value !== '';
    finishField();
    if (explicit) {
      totalCells += values.length;
      if (totalCells > 1_000_000) throw new ConnectionError('El CSV supera un millón de celdas.');
      rows.push({ row: recordLine, values });
      if (rows.length > maxRows) throw new ConnectionError('El CSV supera 50 000 filas de datos.');
      width = Math.max(width, values.length);
    }
    values = [];
  };

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const newline = char === '\r' || char === '\n';
    if (quoted && char === '"') {
      if (text[index + 1] === '"') { value += '"'; index++; }
      else { quoted = false; closed = true; }
    } else if (!quoted && char === delimiter) finishField();
    else if (newline) {
      const crlf = char === '\r' && text[index + 1] === '\n';
      if (quoted) value += crlf ? '\r\n' : char;
      else finishRow();
      if (crlf) index++;
      line++;
      if (!quoted) recordLine = line;
    } else if (closed) throw new ConnectionError(`El CSV tiene comillas inválidas en la línea ${line}.`);
    else if (!quoted && char === '"' && value === '') quoted = wasQuoted = true;
    else value += char;
  }
  if (quoted) throw new ConnectionError(`El CSV tiene una celda sin cerrar desde la línea ${recordLine}.`);
  if (value || values.length || wasQuoted) finishRow();
  return { name: 'CSV', rows, width };
}

async function readWorkbook(input: Buffer): Promise<Sheet[]> {
  checkZip(input);
  try {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(input as unknown as ExcelJS.Buffer);
    let totalCells = 0;
    let textBytes = 0;
    return book.worksheets.map(worksheet => {
      const rows: SourceRow[] = [];
      let width = 0;
      worksheet.eachRow(row => {
        if (row.cellCount > maxColumns || rows.length >= maxRows) {
          throw new ConnectionError('La hoja supera 128 columnas o 50 000 filas de datos.');
        }
        totalCells += row.cellCount;
        const values = Array.from({ length: row.cellCount }, (_, index) => fromCell(row.getCell(index + 1)));
        for (const value of values) if (value) textBytes += Buffer.byteLength(value.raw) + Buffer.byteLength(value.text);
        if (totalCells > 1_000_000 || textBytes > 24 * 1024 * 1024) {
          throw new ConnectionError('El libro supera el límite de celdas o texto de importación.');
        }
        width = Math.max(width, values.length);
        rows.push({ row: row.number, values });
      });
      return { name: worksheet.name, rows, width };
    });
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('No se pudo leer el libro XLSX.');
  }
}

function fromCell(cell: ExcelJS.Cell): SourceCell | null {
  let value = cell.value;
  if (cell.isMerged && cell.master.address !== cell.address) {
    return { raw: '', text: '', error: 'Celda combinada sin valor propio.' };
  }
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) {
    value = value.result ?? null;
    if (value === null) return { raw: '', text: '', error: 'La fórmula no tiene un valor guardado.' };
  }
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const date = value.toISOString().slice(0, -1);
    return { text: date, raw: date };
  }
  if (typeof value === 'object' && 'error' in value) return { raw: '', text: '', error: String(value.error) };
  if (typeof value === 'number') {
    const raw = String(value);
    const format = cell.numFmt?.split(';')[0];
    const text = format && /^0{2,128}$/.test(format) && Number.isSafeInteger(value) && value >= 0
      ? raw.padStart(format.length, '0') : raw;
    return { raw, text };
  }
  if (typeof value === 'string' || typeof value === 'boolean') return { raw: String(value), text: String(value) };
  return { raw: cell.text, text: cell.text };
}

// Reject oversized, ZIP64 and otherwise ambiguous central directories before ExcelJS expands them.
function checkZip(bytes: Buffer): void {
  const invalid = () => { throw new ConnectionError('El XLSX es inválido o supera 64 MiB descomprimido.'); };
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65_557); end--) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65_557)) return invalid();
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) return invalid();
  const entries = bytes.readUInt16LE(end + 10);
  let start = bytes.readUInt32LE(end + 16);
  if (!entries || entries > 2048 || start + bytes.readUInt32LE(end + 12) !== end) return invalid();
  let size = 0;
  for (let index = 0; index < entries; index++) {
    if (start + 46 > end || bytes.readUInt32LE(start) !== 0x02014b50 || bytes.readUInt16LE(start + 8) & 1) return invalid();
    const expected = bytes.readUInt32LE(start + 24);
    const compressed = bytes.readUInt32LE(start + 20);
    const method = bytes.readUInt16LE(start + 10);
    const local = bytes.readUInt32LE(start + 42);
    size += expected;
    if (size > maxExpanded || local + 30 > end || bytes.readUInt32LE(local) !== 0x04034b50) return invalid();
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (dataStart + compressed > end) return invalid();
    try {
      if (method === 0 ? compressed !== expected
        : method !== 8 || inflateRawSync(bytes.subarray(dataStart, dataStart + compressed),
          { maxOutputLength: Math.max(expected, 1) }).length !== expected) return invalid();
    } catch {
      return invalid();
    }
    start += 46 + bytes.readUInt16LE(start + 28) + bytes.readUInt16LE(start + 30) + bytes.readUInt16LE(start + 32);
  }
  if (start !== end) invalid();
}
