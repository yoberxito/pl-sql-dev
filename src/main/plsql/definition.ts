import { createHash } from 'node:crypto';
import type { PlsqlRef } from '../../shared/plsql';
import { ConnectionError } from '../connections/validation';
import { splitScript } from '../execution/script';
import { quoteIdentifier } from '../grid/values';

interface Token { value: string; start: number; end: number }
const lexical = /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:""|[^"])*"|[A-Za-z][\w$#]*|./gy;
const identifier = /^(?:"(?:""|[^"])*"|[A-Za-z][\w$#]*)$/;

function headerTokens(source: string): Token[] {
  const tokens: Token[] = [];
  for (const match of source.matchAll(lexical)) {
    if (/^\s+$/.test(match[0]) || match[0].startsWith('--') || match[0].startsWith('/*')) continue;
    tokens.push({ value: match[0], start: match.index, end: match.index + match[0].length });
    if (tokens.length >= 13) break;
  }
  return tokens;
}

function normalize(name: string): string {
  return name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name.toUpperCase();
}

export function revision(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

export function definitionHeader(source: string, target: PlsqlRef): {
  start: number; end: number; wrapped: boolean; edition?: string;
} {
  const tokens = headerTokens(source);
  const keyword = (index: number) => tokens[index]?.value.toUpperCase();
  let cursor = 0;
  if (keyword(cursor) === 'CREATE') {
    cursor++;
    if (keyword(cursor) === 'OR' && keyword(cursor + 1) === 'REPLACE') cursor += 2;
  }
  const edition = ['EDITIONABLE', 'NONEDITIONABLE'].includes(keyword(cursor)) ? keyword(cursor++) : undefined;
  for (const kind of target.kind.split(' ')) {
    if (keyword(cursor++) !== kind) throw new ConnectionError(`La cabecera debe declarar ${target.kind}.`);
  }
  const first = tokens[cursor++];
  if (!first || !identifier.test(first.value)) throw new ConnectionError('Falta el nombre del objeto PL/SQL.');
  let owner: string | undefined;
  let name = first;
  if (keyword(cursor) === '.') {
    cursor++;
    owner = normalize(first.value);
    name = tokens[cursor++];
    if (!name || !identifier.test(name.value)) throw new ConnectionError('Nombre de objeto PL/SQL inválido.');
  }
  if ((owner !== undefined && owner !== target.owner) || normalize(name.value) !== target.name) {
    throw new ConnectionError('El esquema o el nombre de la cabecera difiere del objeto abierto.');
  }
  return { start: tokens[0].start, end: name.end, wrapped: keyword(cursor) === 'WRAPPED', edition };
}

export function compileDefinition(source: string, target: PlsqlRef, editionable?: 'Y' | 'N'): string {
  const header = definitionHeader(source, target);
  if (header.wrapped) throw new ConnectionError('El código encapsulado con WRAP es de solo lectura.');
  const edition = editionable === 'Y' ? 'EDITIONABLE' : editionable === 'N' ? 'NONEDITIONABLE' : header.edition;
  const text = `${source.slice(0, header.start)}CREATE OR REPLACE ${edition ? edition + ' ' : ''}${target.kind} ${quoteIdentifier(target.owner)}.${quoteIdentifier(target.name)}${source.slice(header.end)}`;
  const statements = splitScript(text);
  if (statements.length !== 1 || statements[0].verb !== 'CREATE') {
    throw new ConnectionError('Compila una sola definición PL/SQL. Usa el editor SQL para scripts.');
  }
  return statements[0].text;
}
