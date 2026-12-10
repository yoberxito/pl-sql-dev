import type { SqlSource } from '../../shared/execution';
import { ConnectionError } from '../connections/validation';

export interface Statement {
  text: string;
  line: number;
  start: number;
  end: number;
  verb: string;
  implicitCommit: boolean;
  destructive: boolean;
  sensitive: boolean;
  bindNames: string[];
}

const ddl = new Set(['ALTER', 'ANALYZE', 'AUDIT', 'COMMENT', 'CREATE', 'DROP', 'FLASHBACK', 'GRANT',
  'NOAUDIT', 'PURGE', 'RENAME', 'REVOKE', 'TRUNCATE']);
const changes = new Set(['UPDATE', 'DELETE', 'MERGE', 'FLASHBACK', 'PURGE', 'GRANT', 'REVOKE']);
const blockObjects = new Set(['FUNCTION', 'PACKAGE', 'PROCEDURE', 'TRIGGER']);

export function parseSource(source: SqlSource): Statement[] {
  const script = splitScript(source.text, source.firstLine, source.mode === 'current' ? source.cursor : undefined, source.mode === 'current' ? undefined : 100);
  if (source.mode !== 'current') return script;
  const current = script.find(statement => source.cursor >= statement.start && source.cursor < statement.end)
    ?? script.find(statement => statement.end <= source.cursor
      && /^[\t ]*$/.test(source.text.slice(statement.end, source.cursor)))
    ?? script.find(statement => statement.start >= source.cursor) ?? script.at(-1);
  return current ? [current] : [];
}

// Match opaque regions first. The fallback alternatives let us report an unclosed literal or comment.
export const oracleSqlTokens = /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(?:n?q)'(?:\[[\s\S]*?(?:\]'|$)|\{[\s\S]*?(?:\}'|$)|\([\s\S]*?(?:\)'|$)|<[\s\S]*?(?:>'|$)|([^\s])[\s\S]*?(?:\1'|$))|n?'(?:''|[^'])*?(?:'(?!')|$)|"(?:""|[^"])*?(?:"(?!")|$)|:[\w$#]+|[a-z_][\w$#]*|[0-9]+|[;\/]|[^\s]/gi;

export function splitScript(text: string, firstLine = 1, stopAt?: number, limit?: number): Statement[] {
  const statements: Statement[] = [];
  let boundary = 0;
  let start = -1;
  let line = firstLine;
  let lineOffset = 0;
  let statementLine = firstLine;
  let lastCodeEnd = 0;
  let lastSemicolon = -1;
  let words: string[] = [];
  let names = new Set<string>();

  function finish(end: number, through: number, stripTerminator: boolean): void {
    if (start >= 0) {
      const sql = stripTerminator && lastSemicolon >= start && lastSemicolon + 1 === lastCodeEnd
        ? text.slice(boundary, lastSemicolon) + text.slice(lastSemicolon + 1, end)
        : text.slice(boundary, end);
      if (sql.trim()) {
        if (limit !== undefined && statements.length >= limit) throw new ConnectionError('El script admite hasta 100 sentencias por ejecución.');
        const verb = words[0] ?? 'SQL';
        statements.push({ text: sql.trim(), line: statementLine, start, end: through, verb,
          implicitCommit: ddl.has(verb) && !(verb === 'ALTER' && ['SESSION', 'SYSTEM'].includes(words[1])),
          destructive: changes.has(verb) || (verb === 'ALTER' && words[1] === 'SYSTEM'),
          sensitive: (verb === 'CREATE' || verb === 'ALTER') && (words[1] === 'USER' || words.includes('LINK')),
          bindNames: ddl.has(verb) ? [] : [...names] });
      }
    }
    boundary = through;
    start = -1;
    lastCodeEnd = 0;
    lastSemicolon = -1;
    words = [];
    names = new Set();
  }

  const reachedCursor = () => {
    const last = statements.at(-1);
    return stopAt !== undefined && !!last && (last.end > stopAt
      || /^[\t ]*$/.test(text.slice(last.end, stopAt)));
  };

  for (const match of text.matchAll(oracleSqlTokens)) {
    const token = match[0];
    const offset = match.index;
    line += countLines(text.slice(lineOffset, offset));
    lineOffset = offset;
    if (token.startsWith('--')) continue;
    if (token.startsWith('/*')) {
      if (!token.endsWith('*/') || token.length < 4) throw new ConnectionError(`Comentario sin cerrar en la línea ${line}.`);
      continue;
    }
    if (/^(?:n?q|n)?'|^"/i.test(token) && !closedLiteral(token)) {
      throw new ConnectionError(`Literal o identificador sin cerrar en la línea ${line}.`);
    }

    const blockMode = mode(words);
    if (token === '/' && onOwnLine(text, offset)) {
      finish(offset, offset + 1, blockMode !== 'block');
      if (reachedCursor()) return statements;
      continue;
    }
    if (token === ';' && blockMode === 'sql') {
      finish(offset, offset + 1, false);
      if (reachedCursor()) return statements;
      continue;
    }
    if (start < 0) {
      start = offset;
      statementLine = line;
    }
    if (words.length < 8 && /^[a-z_][\w$#]*$/i.test(token)) words.push(token.toUpperCase());
    if (token[0] === ':' && token.length > 1) names.add(token.slice(1).toUpperCase());
    if (token === ';') lastSemicolon = offset;
    lastCodeEnd = offset + token.length;
  }
  finish(text.length, text.length, mode(words) !== 'block');
  return statements;
}

function mode(words: string[]): 'sql' | 'block' | 'with-block' {
  const [first, second] = words;
  if (first === 'DECLARE' || first === 'BEGIN') return 'block';
  if (first === 'WITH' && (second === 'FUNCTION' || second === 'PROCEDURE')) return 'with-block';
  if (first !== 'CREATE') return 'sql';
  let index = second === 'OR' && words[2] === 'REPLACE' ? 3 : 1;
  if (words[index] === 'EDITIONABLE' || words[index] === 'NONEDITIONABLE') index++;
  if (words[index] === 'TYPE') return words[index + 1] === 'BODY' ? 'block' : 'sql';
  return blockObjects.has(words[index]) ? 'block' : 'sql';
}

function countLines(text: string): number {
  return text.match(/\r\n|\r|\n/g)?.length ?? 0;
}

function onOwnLine(text: string, offset: number): boolean {
  const start = Math.max(text.lastIndexOf('\n', offset - 1), text.lastIndexOf('\r', offset - 1)) + 1;
  if (text.slice(start, offset).trim()) return false;
  const end = text.slice(offset + 1).search(/[\r\n]/);
  return !text.slice(offset + 1, end < 0 ? text.length : offset + 1 + end).trim();
}

function closedLiteral(token: string): boolean {
  const q = token.match(/^n?q'(.)/i);
  if (q) {
    const pairs: Record<string, string> = { '[': ']', '{': '}', '(': ')', '<': '>' };
    return token.length >= q[0].length + 2 && token.endsWith(`${pairs[q[1]] ?? q[1]}'`);
  }
  const quote = token[0] === '"' ? '"' : "'";
  const body = token.slice(token.indexOf(quote) + 1);
  return body.endsWith(quote) && (body.match(new RegExp(quote, 'g'))?.length ?? 0) % 2 === 1;
}
