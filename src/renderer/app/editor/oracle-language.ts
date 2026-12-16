import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/editor/editor.all.js';
import { format } from 'sql-formatter';
import type { CatalogCompletion, CompletionRequest } from '../../../shared/catalog';

export const oracleLanguageId = 'oracle-sql';

const keywords = `
  ACCESS ADD ALL ALTER AND ANY ARRAY AS ASC AUTHID BEGIN BETWEEN BODY BULK BY CASE CAST CHECK CLOSE
  CLUSTER COLLECT COLUMN COMMENT COMMIT CONNECT CONSTANT CONSTRAINT CREATE CROSS CURRENT CURSOR
  DATE DECLARE DEFAULT DELETE DESC DISTINCT DROP ELSE ELSIF END EXCEPTION EXECUTE EXISTS EXIT FETCH
  FIRST FOR FORALL FOREIGN FROM FULL FUNCTION GOTO GRANT GROUP HAVING IDENTIFIED IF IMMEDIATE IN
  INDEX INNER INSERT INTERSECT INTO IS JOIN LATERAL LEFT LEVEL LIKE LIMIT LOCK LOOP MATCHED MERGE
  MINUS MODEL NATURAL NEXT NOCOPY NOT NULL NULLS OF OFFSET ON OPEN OR ORDER OUT OUTER OVER PACKAGE
  PARTITION PIVOT PRAGMA PRIMARY PRIOR PROCEDURE RAISE RAISE_APPLICATION_ERROR RECORD REFERENCES
  REPLACE RETURN RETURNING REVOKE RIGHT ROLLBACK ROW ROWID ROWNUM ROWTYPE SAVEPOINT SELECT SEQUENCE
  SET SOME START SUBTYPE SYNONYM TABLE THEN TO TRIGGER TRUNCATE TYPE UNION UNIQUE UNPIVOT UPDATE
  USING VALUES VARIABLE VIEW WHEN WHERE WHILE WITH WITHIN
`.trim().split(/\s+/);

const types = 'BINARY_DOUBLE BINARY_FLOAT BLOB BOOLEAN CHAR CLOB INTEGER INTERVAL LONG NCHAR NCLOB NUMBER NVARCHAR2 PLS_INTEGER RAW REAL TIMESTAMP VARCHAR VARCHAR2'.split(' ');
const builtins = 'ABS AVG COALESCE COUNT DBMS_OUTPUT DBMS_SQL DECODE DUAL JSON_OBJECT MAX MIN NVL NVL2 REGEXP_LIKE SUM SYSDATE SYSTIMESTAMP TO_CHAR TO_DATE TO_NUMBER TRIM UPPER LOWER'.split(' ');

type WorkerHost = typeof globalThis & { MonacoEnvironment?: { getWorker(): Worker } };
(globalThis as WorkerHost).MonacoEnvironment = {
  getWorker: () => new Worker(new URL('./monaco.worker', import.meta.url), { type: 'module' }),
};

export function formatOracleSql(text: string): string {
  return format(text, { language: 'plsql', tabWidth: 2, keywordCase: 'upper' });
}

export function registerOracleLanguage(
  activeConnection: () => string | undefined,
): monaco.IDisposable {
  const registration = [
    monaco.languages.register({ id: oracleLanguageId, extensions: ['.sql', '.pck'], aliases: ['Oracle SQL / PL/SQL'] }),
    monaco.languages.setLanguageConfiguration(oracleLanguageId, {
      comments: { lineComment: '--', blockComment: ['/*', '*/'] },
      brackets: [['(', ')'], ['[', ']']],
      autoClosingPairs: [{ open: '(', close: ')' }, { open: "'", close: "'", notIn: ['string', 'comment'] }],
      surroundingPairs: [{ open: '(', close: ')' }, { open: '"', close: '"' }, { open: "'", close: "'" }],
    }),
    monaco.languages.setMonarchTokensProvider(oracleLanguageId, {
      ignoreCase: true, keywords, types, builtins, defaultToken: '',
      tokenizer: {
        root: [
          [/--.*$/, 'comment'], [/\/\*/, 'comment', '@comment'],
          [/[nN]?[qQ]'\[/, 'string', '@qSquare'], [/[nN]?[qQ]'\{/, 'string', '@qBrace'],
          [/[nN]?[qQ]'\(/, 'string', '@qParen'], [/[nN]?[qQ]'</, 'string', '@qAngle'],
          [/[nN]?[qQ]'([^\s'\[\{\(<]).*?\1'/, 'string'],
          [/[nN]?'/, 'string', '@string'],
          [/"(?:[^"]|"")*"/, 'identifier'],
          [/[a-z_][\w$#]*/, {
            cases: { '@keywords': 'keyword', '@types': 'type', '@builtins': 'predefined', '@default': 'identifier' },
          }],
          [/\d+(?:\.\d*)?(?:e[+-]?\d+)?[df]?/, 'number'],
          [/:[a-z_][\w$#]*/, 'variable'],
          [/[(),.;]/, 'delimiter'], [/[+\-*/<>=!|:&%]/, 'operator'],
        ],
        comment: [[/\*\//, 'comment', '@pop'], [/./, 'comment']],
        string: [[/''/, 'string.escape'], [/'/, 'string', '@pop'], [/./, 'string']],
        qSquare: [[/\]'/, 'string', '@pop'], [/./, 'string']],
        qBrace: [[/\}'/, 'string', '@pop'], [/./, 'string']],
        qParen: [[/\)'/, 'string', '@pop'], [/./, 'string']],
        qAngle: [[/>'/, 'string', '@pop'], [/./, 'string']],
      },
    }),
    monaco.languages.registerCompletionItemProvider(oracleLanguageId, {
      triggerCharacters: ['.'],
      async provideCompletionItems(model, position, _context, token) {
        const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const prefix = line.match(/(?:"(?:[^"]|"")*|[\w$#]+)$/)?.[0] ?? '';
        const rawPrefix = prefix.startsWith('"') ? prefix.slice(1).replaceAll('""', '"') : prefix;
        const range = new monaco.Range(position.lineNumber, position.column - prefix.length, position.lineNumber, position.column);
        const qualifier = line.slice(0, line.length - prefix.length).match(/("(?:[^"]|"")*"|[\w$#]+)\s*\.\s*$/)?.[1];
        const suggestions: monaco.languages.CompletionItem[] = qualifier || prefix.startsWith('"') ? [] : keywords
          .concat(types, builtins)
          .filter(word => word.startsWith(rawPrefix.toUpperCase()))
          .map(word => ({ label: word, insertText: word, range, kind: monaco.languages.CompletionItemKind.Keyword, sortText: `1-${word}` }));

        const api = window.sqlStudio?.catalog;
        const id = activeConnection();
        if (!id || !api || token.isCancellationRequested) return { suggestions };
        const request = completionContext(model.getValue(), model.getOffsetAt(position), rawPrefix, qualifier);
        try {
          const groups = await Promise.all(request.map(item => api.complete(id, item.query)));
          if (token.isCancellationRequested || id !== activeConnection()) return { suggestions: [] };
          const seen = new Set<string>();
          groups.forEach((group, index) => {
            if (!group.ok) return;
            for (const entry of group.value) {
              const insertText = suggestionText(entry, request[index].qualified);
              if (seen.has(insertText)) continue;
              seen.add(insertText);
              suggestions.push({
                label: entry.name, insertText, filterText: prefix.startsWith('"') ? quote(entry.name) : entry.name,
                detail: entry.kind === 'COLUMN' ? 'Columna' : `${entry.owner} · ${entry.kind}`,
                kind: entry.kind === 'COLUMN' ? monaco.languages.CompletionItemKind.Field : monaco.languages.CompletionItemKind.Struct,
                range, sortText: `0-${entry.name}`,
              });
            }
          });
        } catch {
          // Local keywords remain available if metadata cannot be read.
        }
        return { suggestions };
      },
    }),
  ];
  return { dispose() { for (const item of registration) item?.dispose(); } };
}

interface Source { owner?: string; table: string; alias?: string }

function completionContext(sql: string, cursor: number, prefix: string, qualifier?: string):
  Array<{ query: CompletionRequest; qualified: boolean }> {
  const scanStart = Math.max(0, cursor - 64_000);
  sql = sql.slice(scanStart, cursor + 64_000);
  cursor -= scanStart;
  const identifier = /^(?:"(?:""|[^"])*"|[A-Za-z_][\w$#]*)$/;
  const tokens = sql.matchAll(/--[^\r\n]*|\/\*[\s\S]*?\*\/|[qQ]'\[[\s\S]*?\]'|[qQ]'\{[\s\S]*?\}'|[qQ]'\([\s\S]*?\)'|[qQ]'<[\s\S]*?>'|'(?:''|[^'])*'|"(?:""|[^"])*"|[A-Za-z_][\w$#]*|[().,;]/g);
  const statement: string[] = [];
  for (const match of tokens) {
    if (match[0] === ';') {
      if (match.index >= cursor) break;
      statement.length = 0;
    } else {
      statement.push(match[0]);
    }
  }

  const sources: Source[] = [];
  for (let index = 0; index < statement.length - 1; index++) {
    if (!['FROM', 'JOIN', 'UPDATE', 'INTO'].includes(statement[index].toUpperCase())) continue;
    const first = statement[index + 1];
    if (!identifier.test(first)) continue;
    let next = index + 2;
    const source: Source = { table: normalize(first) };
    if (statement[next] === '.' && statement[next + 1] && identifier.test(statement[next + 1])) {
      source.owner = source.table;
      source.table = normalize(statement[next + 1]);
      next += 2;
    }
    if (statement[next]?.toUpperCase() === 'AS') next++;
    const alias = statement[next];
    if (alias && identifier.test(alias) && !keywords.includes(alias.toUpperCase())) {
      source.alias = normalize(alias);
    }
    if (!sources.some(existing => existing.owner === source.owner && existing.table === source.table && existing.alias === source.alias)) {
      sources.push(source);
    }
  }

  if (qualifier) {
    const name = normalize(qualifier);
    const source = sources.find(entry => entry.alias === name || entry.table === name);
    return [{ query: source ? { prefix, owner: source.owner, table: source.table } : { prefix, owner: name }, qualified: true }];
  }
  return [
    { query: { prefix }, qualified: false },
    ...sources.slice(0, 3).map(source => ({ query: { prefix, owner: source.owner, table: source.table }, qualified: false })),
  ];
}

function normalize(identifier: string): string {
  return identifier.startsWith('"') ? identifier.slice(1, -1).replaceAll('""', '"') : identifier.toUpperCase();
}

function quote(identifier: string): string {
  return /^[A-Z][A-Z0-9_$#]*$/.test(identifier) && !keywords.includes(identifier)
    ? identifier : `"${identifier.replaceAll('"', '""')}"`;
}

function suggestionText(entry: CatalogCompletion, qualified: boolean): string {
  const name = quote(entry.name);
  return entry.kind === 'COLUMN' || qualified ? name : `${quote(entry.owner)}.${name}`;
}
