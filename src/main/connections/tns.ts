import { execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync, statSync, constants } from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';
import { ConnectionError } from '../errors';

const maxFileBytes = 1024 * 1024;
export const tnsAliasPattern = /^[A-Za-z0-9_.$#-]{1,253}$/;

export function tnsConfigDirectory(clientDirectory: string, env = process.env): string | undefined {
  const configured = env.TNS_ADMIN;
  if (configured && isAbsolute(configured)) return configured;
  const local = [clientDirectory, env.ORACLE_HOME].filter((root): root is string => !!root && isAbsolute(root))
    .map(root => join(root, 'network', 'admin')).find(hasTnsFile);
  if (local || process.platform !== 'win32') return local;
  return windowsOracleDirectories(env).find(directory => isAbsolute(directory) && hasTnsFile(directory));
}

function hasTnsFile(directory: string): boolean {
  try { return statSync(join(directory, 'tnsnames.ora')).isFile(); }
  catch { return false; }
}

function windowsOracleDirectories(env: NodeJS.ProcessEnv): string[] {
  const systemRoot = env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) return [];
  try {
    const records = execFileSync(join(systemRoot, 'System32', 'reg.exe'), ['query', 'HKLM\\SOFTWARE\\ORACLE', '/s', '/reg:64'], {
      encoding: 'utf8', timeout: 1_500, maxBuffer: 256 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseOracleRegistry(records, env);
  } catch {
    return [];
  }
}

export function parseOracleRegistry(records: string, env: NodeJS.ProcessEnv): string[] {
  const homes: Array<{ home?: string; admin?: string }> = [];
  let current: { home?: string; admin?: string } | undefined;
  for (const line of records.split(/\r?\n/)) {
    if (/^HKEY_LOCAL_MACHINE\\SOFTWARE\\ORACLE(?:$|\\)/i.test(line.trim())) {
      current = {};
      homes.push(current);
    }
    const match = /^\s+(TNS_ADMIN|ORACLE_HOME)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(line);
    if (current && match) {
      const value = match[2].trim().replace(/%([^%]+)%/g, (token, name: string) => env[name] ?? token);
      current[match[1].toUpperCase() === 'TNS_ADMIN' ? 'admin' : 'home'] = value;
    }
  }
  return homes.flatMap(({ admin, home }) => {
    if (admin) return [admin];
    return home ? [win32.join(home, 'network', 'admin')] : [];
  });
}

export function listTnsAliases(directory?: string): string[] {
  if (!directory) return [];
  let fd: number;
  try {
    fd = openSync(join(directory, 'tnsnames.ora'), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new ConnectionError('No se pudo leer el archivo tnsnames.ora.');
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxFileBytes) {
      throw new ConnectionError('El archivo tnsnames.ora debe ser un archivo regular de hasta 1 MiB.');
    }
    const buffer = Buffer.alloc(stat.size);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return parseTnsAliases(buffer.toString('utf8', 0, read));
  } finally {
    closeSync(fd);
  }
}

export function parseTnsAliases(source: string): string[] {
  const content = source.replace(/"[^"]*"|'[^']*'|[A-Za-z0-9_.$-][A-Za-z0-9_.$#-]*|#[^\r\n]*/g,
    token => token.startsWith('#') ? '' : token);
  const aliases = new Map<string, string>();
  let depth = 0;
  let assignment: string[] = [];
  let start = 0;
  for (const match of content.matchAll(/"[^"]*"|'[^']*'|[()]/g)) {
    const [token] = match;
    if (token === '(' && depth++ === 0) {
      const declaration = content.slice(Math.max(start, match.index - 4096), match.index).trimEnd();
      const lines = declaration.endsWith('=') ? declaration.slice(0, -1).trimEnd().split(/[\r\n]+/) : [];
      let names = lines.pop() ?? '';
      while (lines.at(-1)?.trimEnd().endsWith(',')) names = lines.pop() + names;
      assignment = names.split(',').map(alias => alias.trim().replace(/^"([^"]+)"$/, '$1'));
      if (!assignment.every(alias => tnsAliasPattern.test(alias))) assignment = [];
    } else if (token === ')' && depth > 0 && --depth === 0) {
      for (const alias of assignment) {
        const key = alias.toUpperCase();
        if (key !== 'IFILE' && tnsAliasPattern.test(alias) && !aliases.has(key)) aliases.set(key, alias);
      }
      start = match.index + 1;
    }
  }
  return [...aliases.values()].sort((left, right) => left.localeCompare(right));
}
