import type { TableRef } from '../../shared/grid';

export function simpleSelectTable(sql: string): TableRef | undefined {
  const identifier = '("(?:[^"]|"")+"|[A-Za-z][A-Za-z0-9_$#]*)';
  const match = new RegExp(`^\\s*SELECT\\s+\\*\\s+FROM\\s+${identifier}(?:\\s*\\.\\s*${identifier})?\\s*$`, 'i').exec(sql);
  if (!match) return undefined;
  const normalize = (value: string) => value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value.toUpperCase();
  return match[2] ? { owner: normalize(match[1]), name: normalize(match[2]) } : { name: normalize(match[1]) };
}
