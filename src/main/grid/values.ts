import { EventEmitter, once } from 'node:events';
import type { CellType, TableValue } from '../../shared/grid';
import type { OracleBind } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';

export interface GridConstants {
  OUT_FORMAT_OBJECT: number;
  OUT_FORMAT_ARRAY: number;
  BIND_IN: number;
  STRING: unknown;
  CLOB: unknown;
  BLOB: unknown;
}

export const lobLimit = 8192;
export const previewLimit = 4096;
const dateFormat = 'YYYY-MM-DD"T"HH24:MI:SS';
const timestampFormat = `${dateFormat}.FF9`;
const numericLocale = "NLS_NUMERIC_CHARACTERS=''.,''";

export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function category(type: string): CellType {
  if (['CHAR', 'VARCHAR2', 'NCHAR', 'NVARCHAR2'].includes(type)) return 'text';
  if (type === 'NUMBER' || type === 'FLOAT') return 'number';
  if (type === 'DATE') return 'date';
  if (/^TIMESTAMP(?:\(\d+\))?$/.test(type)) return 'timestamp';
  if (type === 'CLOB') return 'clob';
  if (type === 'BLOB') return 'blob';
  return 'other';
}

export function projection(name: string, type: CellType): string {
  const column = quoteIdentifier(name);
  switch (type) {
    case 'number': return `TO_CHAR(${column},'TM9','${numericLocale}')`;
    case 'date': return `TO_CHAR(${column},'${dateFormat}')`;
    case 'timestamp': return `TO_CHAR(${column},'${timestampFormat}')`;
    case 'other': return "'[Tipo Oracle no editable]'";
    default: return column;
  }
}

export function bindExpression(type: CellType, name: string): string {
  const placeholder = `:${name}`;
  if (type === 'number') return `TO_NUMBER(REPLACE(${placeholder},'.',SUBSTR(TO_CHAR(1.1,'FM0D0'),2,1)))`;
  if (type === 'date') return `TO_DATE(${placeholder},'FX${dateFormat}')`;
  if (type === 'timestamp') return `TO_TIMESTAMP(${placeholder},'FX${timestampFormat}')`;
  return placeholder;
}

export function valueBind(type: CellType, name: string, value: TableValue, driver: GridConstants):
  { expression: string; bind: OracleBind } {
  const bind: OracleBind = { dir: driver.BIND_IN, type: driver.STRING, val: value };
  if (type === 'other') throw new ConnectionError('El tipo de columna es de solo lectura.');
  if (type === 'clob' || type === 'blob') {
    bind.type = type === 'clob' ? driver.CLOB : driver.BLOB;
    if (value !== null && type === 'blob') {
      if (!/^(?:[0-9a-f]{2})*$/i.test(value) || value.length > lobLimit * 2) {
        throw new ConnectionError('BLOB requiere hexadecimal de hasta 8 KiB, sin prefijo.');
      }
      bind.val = Buffer.from(value, 'hex');
    } else if (value !== null && Buffer.byteLength(value) > lobLimit) {
      throw new ConnectionError('El CLOB editable admite hasta 8 KiB.');
    }
  }
  const expression = bindExpression(type, name);
  if (value === null) return { expression, bind };
  switch (type) {
    case 'number': {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || value.length > 128) {
        throw new ConnectionError('Introduce un NUMBER con punto decimal y sin separador de miles.');
      }
      const [mantissa, power] = value.toUpperCase().replace(/^[+-]/, '').split('E');
      const [integral, fractional = ''] = mantissa.split('.');
      const digits = integral + fractional;
      const first = digits.search(/[1-9]/);
      if (first < 0) return { expression, bind: { ...bind, val: '0' } };
      const significant = digits.slice(first).replace(/0+$/, '');
      const exponent = Number(power ?? '0') + integral.length - first - 1;
      if (significant.length > 38 || !Number.isInteger(exponent) || exponent < -130 || exponent > 125) {
        throw new ConnectionError('NUMBER fuera del rango o de los 38 dígitos significativos de Oracle.');
      }
      const fraction = significant.slice(1) || '0';
      bind.val = `${value.startsWith('-') ? '-' : '+'}${significant[0]}.${fraction}E${exponent < 0 ? '-' : '+'}${Math.abs(exponent)}`;
      return { expression, bind };
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2})?$/.test(value)) {
        throw new ConnectionError('DATE requiere AAAA-MM-DD o AAAA-MM-DDTHH:MM:SS.');
      }
      bind.val = value.length === 10 ? `${value}T00:00:00` : value.replace(' ', 'T');
      return { expression, bind };
    case 'timestamp':
      if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/.test(value)) {
        throw new ConnectionError('TIMESTAMP requiere AAAA-MM-DDTHH:MM:SS y admite nueve decimales.');
      }
      const timestamp = value.replace(' ', 'T');
      bind.val = timestamp.includes('.') ? timestamp.padEnd(29, '0') : `${timestamp}.000000000`;
      return { expression, bind };
    default: return { expression, bind };
  }
}

interface LobValue extends EventEmitter {
  getData(): Promise<string | Buffer | null>;
  destroy(): void;
  closed?: boolean;
  length: number;
}

export function isLob(value: unknown): value is LobValue {
  return value instanceof EventEmitter && 'getData' in value && typeof value.getData === 'function'
    && 'destroy' in value && typeof value.destroy === 'function';
}

export async function closeLob(value: LobValue): Promise<void> {
  if (value.closed) return;
  const closed = once(value, 'close');
  value.destroy();
  await closed;
}

export async function readLob(value: LobValue): Promise<TableValue> {
  try {
    if (value.length > lobLimit) throw new ConnectionError('LOB superior al límite de vista previa.');
    const data = await value.getData();
    return Buffer.isBuffer(data) ? data.toString('hex').toUpperCase() : data;
  } finally {
    await closeLob(value);
  }
}
