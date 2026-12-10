import type { TableRef } from '../../shared/grid';
import { oracleSqlTokens } from '../execution/script';

const identifier = '("(?:[^"]|"")+"|[A-Za-z][A-Za-z0-9_$#]*)';
const selectTable = new RegExp(`^\\s*SELECT\\s+\\*\\s+FROM\\s+${identifier}(?:\\s*\\.\\s*${identifier})?(?=\\s|$)`, 'i');

const aliasIdentifier = new RegExp(`^${identifier}$`);

function readRef(match: RegExpExecArray): TableRef {
  const normalize = (value: string) => value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value.toUpperCase();
  return match[2] ? { owner: normalize(match[1]), name: normalize(match[2]) } : { name: normalize(match[1]) };
}

export function simpleSelectTable(sql: string): TableRef | undefined {
  const match = selectTable.exec(sql);
  return match && !sql.slice(match[0].length).trim() ? readRef(match) : undefined;
}

export interface LockedSelect {
  table: TableRef;
  alias?: string;
  predicate?: string;
  lock: string;
}

const otherClauses = new Set([',', 'UNION', 'INTERSECT', 'MINUS', 'EXCEPT', 'ORDER', 'GROUP', 'CONNECT',
  'START', 'HAVING', 'MODEL', 'FETCH', 'OFFSET', 'MATCH_RECOGNIZE', 'QUALIFY']);

export function lockedSelectTable(sql: string): LockedSelect | undefined {
  const match = selectTable.exec(sql);
  if (!match) return undefined;
  const rest = sql.slice(match[0].length);
  const top: Array<{ text: string; raw: string; index: number }> = [];
  let depth = 0;
  for (const token of rest.matchAll(oracleSqlTokens)) {
    const text = token[0].toUpperCase();
    if (text.startsWith('--') || text.startsWith('/*')) continue;
    if (text === ';') return undefined;
    if (text === ')' && --depth < 0) return undefined;
    if (depth === 0) top.push({ text, raw: token[0], index: token.index });
    if (text === '(') depth++;
  }
  if (depth !== 0) return undefined;
  const initial = top[0];
  const alias = initial && initial.text !== 'WHERE' && initial.text !== 'FOR' && aliasIdentifier.test(initial.raw)
    ? initial.raw : undefined;
  const offset = alias ? 1 : 0;
  const first = top[offset];
  const lockIndex = top.findIndex(token => token.text === 'FOR');
  if (!first || lockIndex < offset || (first.text !== 'WHERE' && lockIndex !== offset)) return undefined;
  const lock = top.slice(lockIndex).map(token => token.text).join(' ');
  if (!/^FOR UPDATE(?: NOWAIT| WAIT \d+| SKIP LOCKED)?$/.test(lock)) return undefined;
  if (top.slice(offset + 1, lockIndex).some(token => otherClauses.has(token.text))) return undefined;
  const predicate = first.text === 'WHERE' ? rest.slice(first.index + first.text.length, top[lockIndex].index).trim() : undefined;
  if (first.text === 'WHERE' && !predicate) return undefined;
  return { table: readRef(match), ...(alias ? { alias } : {}), predicate, lock };
}
