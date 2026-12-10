import type { PlsqlRef, Routine, RoutineArgument, RoutineValue } from '../../shared/plsql';
import type { OracleBinds } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';
import { quoteIdentifier, valueBind, type GridConstants } from '../grid/values';

export const scalarTypes: Readonly<Record<string, string>> = {
  VARCHAR2: 'VARCHAR2(32767)', CHAR: 'VARCHAR2(32767)', NUMBER: 'NUMBER', FLOAT: 'FLOAT',
  'PLS_INTEGER': 'PLS_INTEGER', 'BINARY_INTEGER': 'BINARY_INTEGER',
  DATE: 'DATE', TIMESTAMP: 'TIMESTAMP(9)', RAW: 'RAW(16383)',
};

interface RoutineConstants extends GridConstants { BIND_OUT: number }

export function compileCall(target: PlsqlRef, routine: Routine, alternatives: Routine[], values: RoutineValue[], driver: RoutineConstants):
  { sql: string; binds: OracleBinds; outputs: Array<{ name: string; key: string }> } {
  if (!routine.executable) throw new ConnectionError('La firma tiene tipos de parámetros no compatibles con el ejecutor.');
  const byPosition = new Map(values.map(value => [value.position, value]));
  const inputs = routine.arguments.filter(argument => argument.direction !== 'OUT');
  if (byPosition.size !== values.length || inputs.length !== values.length || inputs.some(input => !byPosition.has(input.position))) {
    throw new ConnectionError('Completa los parámetros de entrada de esta firma.');
  }

  const supplied = routine.arguments.filter(argument => {
    if (!byPosition.get(argument.position)?.useDefault) return true;
    if (!argument.defaulted || argument.direction !== 'IN') throw new ConnectionError(`${argument.name} no admite un valor predeterminado.`);
    return false;
  });
  if (alternatives.some(item => item.id !== routine.id && item.name === routine.name && ambiguous(item.arguments, supplied))) {
    throw new ConnectionError('La llamada coincide con otra sobrecarga. Indica parámetros opcionales para distinguirla.');
  }

  const binds: OracleBinds = {};
  const declarations: string[] = [];
  const argumentsSql: string[] = [];
  const assignments: string[] = [];
  const outputs: Array<{ name: string; key: string }> = [];
  for (const argument of supplied) {
    const local = `v${argument.position}`;
    const input = `i${argument.position}`;
    const output = `o${argument.position}`;
    let initializer = '';
    if (argument.direction !== 'OUT') {
      const value = byPosition.get(argument.position)!.value;
      const prepared = inputBind(argument, input, value, driver);
      initializer = ` := ${prepared.expression}`;
      binds[input] = prepared.bind;
    }
    declarations.push(`  ${local} ${scalarTypes[argument.type]}${initializer};`);
    argumentsSql.push(`${quoteIdentifier(argument.name)} => ${local}`);
    if (argument.direction !== 'IN') {
      binds[output] = { dir: driver.BIND_OUT, type: driver.STRING, maxSize: 32767 };
      assignments.push(`  :${output} := ${outputExpression(argument.type, local)};`);
      outputs.push({ name: argument.name, key: output });
    }
  }

  const names = target.kind === 'PROCEDURE' ? [target.owner, target.name] : [target.owner, target.name, routine.name];
  const call = `  ${names.map(quoteIdentifier).join('.')}(${argumentsSql.join(', ')});`;
  const sql = [...(declarations.length ? ['DECLARE', ...declarations] : []), 'BEGIN', call, ...assignments, 'END;'].join('\n');
  return { sql, binds, outputs };
}

function family(type: string): string {
  if (['NUMBER', 'FLOAT', 'PLS_INTEGER', 'BINARY_INTEGER', 'BINARY_FLOAT', 'BINARY_DOUBLE'].includes(type)) return 'number';
  if (['VARCHAR2', 'CHAR', 'NCHAR', 'NVARCHAR2', 'CLOB', 'NCLOB'].includes(type)) return 'text';
  if (type === 'DATE' || type.startsWith('TIMESTAMP')) return 'date';
  return type;
}

function ambiguous(other: RoutineArgument[], supplied: RoutineArgument[]): boolean {
  return other.every(argument => argument.defaulted || supplied.some(input => input.name === argument.name))
    && supplied.every(argument => other.some(input => input.name === argument.name
      && (!input.type || family(input.type) === family(argument.type))));
}

function inputBind(argument: RoutineArgument, input: string, value: string | null, driver: RoutineConstants) {
  if (argument.type === 'RAW') {
    if (value !== null && (!/^(?:[\da-f]{2})*$/i.test(value) || value.length > 32766)) {
      throw new ConnectionError(`El parámetro ${argument.name} requiere hexadecimal sin prefijo.`);
    }
    return { expression: `HEXTORAW(:${input})`, bind: { dir: driver.BIND_IN, type: driver.STRING, val: value } };
  }
  const type = family(argument.type);
  return valueBind(type === 'number' ? 'number' : type === 'date' ? (argument.type === 'DATE' ? 'date' : 'timestamp') : 'text',
    input, value, driver);
}

function outputExpression(type: string, local: string): string {
  if (family(type) === 'number') return `TO_CHAR(${local},'TM9','NLS_NUMERIC_CHARACTERS=''.,''')`;
  if (type === 'DATE') return `TO_CHAR(${local},'YYYY-MM-DD"T"HH24:MI:SS')`;
  if (type === 'TIMESTAMP') return `TO_CHAR(${local},'YYYY-MM-DD"T"HH24:MI:SS.FF9')`;
  if (type === 'RAW') return `RAWTOHEX(${local})`;
  return local;
}
