import { oracleSqlTokens } from '../../../shared/oracle-sql';

export type PackagePart = 'spec' | 'body';
export interface PackageDeclaration { kind: PackagePart; offset: number; bare: boolean }
export interface PackageRoutine { name: string; offset: number }
const identifier = /^(?:"(?:""|[^"])+"|[A-Za-z][\w$#]*)$/;
const declarationClauses = new Set(['AS', 'IS', 'WRAPPED', 'AUTHID', 'ACCESSIBLE', 'DEFAULT', 'SHARING']);
const createPrefix = 'CREATE OR REPLACE ';

export function packageDeclarations(text: string): PackageDeclaration[] {
  const declarations: PackageDeclaration[] = [];
  let previous = '';
  for (const match of text.matchAll(oracleSqlTokens)) {
    const token = match[0];
    if (isComment(token)) continue;
    const keyword = token.toUpperCase();
    if (keyword === 'CREATE' || keyword === 'PACKAGE') {
      const lineStart = Math.max(text.lastIndexOf('\n', match.index - 1), text.lastIndexOf('\r', match.index - 1)) + 1;
      const leading = text.slice(lineStart, match.index).trim();
      const followingCreate = ['CREATE', 'REPLACE', 'EDITIONABLE', 'NONEDITIONABLE'].includes(previous);
      if ((!leading || leading.endsWith('*/')) && !(keyword === 'PACKAGE' && followingCreate)) {
        const declaration = readDeclaration(text, match.index, keyword === 'PACKAGE');
        if (declaration && !declarations.some(item => item.kind === declaration.kind)) declarations.push(declaration);
        if (declarations.length === 2) break;
      }
    }
    previous = keyword;
  }
  return declarations;
}

function readDeclaration(text: string, offset: number, bare: boolean): PackageDeclaration | undefined {
  const matcher = new RegExp(oracleSqlTokens);
  matcher.lastIndex = offset;
  const reader = text.matchAll(matcher);
  function read(): string {
    for (const match of reader) {
      if (!isComment(match[0])) return match[0].toUpperCase();
    }
    return '';
  }
  let token = read();
  if (!bare) {
    token = read();
    if (token === 'OR') {
      if (read() !== 'REPLACE') return undefined;
      token = read();
    }
    if (token === 'EDITIONABLE' || token === 'NONEDITIONABLE') token = read();
  }
  if (token !== 'PACKAGE') return undefined;
  let name = read();
  const kind = name === 'BODY' ? 'body' : 'spec';
  if (kind === 'body') name = read();
  if (!identifier.test(name)) return undefined;
  token = read();
  if (token === '.') {
    if (!identifier.test(read())) return undefined;
    token = read();
  }
  return declarationClauses.has(token) ? { kind, offset, bare } : undefined;
}

function isComment(token: string): boolean {
  return token.startsWith('--') || token.startsWith('/*');
}

export function packageRoutines(text: string): PackageRoutine[] {
  const routines: PackageRoutine[] = [];
  let offset: number | undefined;
  for (const match of text.matchAll(oracleSqlTokens)) {
    const token = match[0];
    if (isComment(token)) continue;
    if (offset !== undefined && identifier.test(token)) routines.push({ name: token, offset });
    offset = /^(?:PROCEDURE|FUNCTION)$/i.test(token) ? match.index : undefined;
  }
  return routines;
}

export function packageExecutionText(text: string, cursor: number): { text: string; cursor: number } {
  let adjusted = cursor;
  for (const declaration of packageDeclarations(text).reverse()) {
    if (!declaration.bare) continue;
    const { offset } = declaration;
    text = text.slice(0, offset) + createPrefix + text.slice(offset);
    if (offset < cursor) adjusted += createPrefix.length;
  }
  return { text, cursor: adjusted };
}
