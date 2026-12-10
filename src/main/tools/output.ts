import type { DbmsOutput } from '../../shared/tools';
import type { OracleSession } from '../connections/oracle-driver';
import { oracleErrorCode } from '../connections/oracle-driver';

export const enableOutput = 'BEGIN SYS.DBMS_OUTPUT.ENABLE(1000000); END;';
export const drainOutput = 'BEGIN SYS.DBMS_OUTPUT.GET_LINES(:lines, :amount); END;';
export const disableOutput = 'BEGIN SYS.DBMS_OUTPUT.DISABLE; END;';

export interface OutputConstants {
  OUT_FORMAT_ARRAY: number;
  BIND_OUT: number;
  BIND_INOUT: number;
  STRING: unknown;
  NUMBER: unknown;
}

export async function captureOutput<T>(
  session: OracleSession, driver: OutputConstants, work: () => Promise<T>,
): Promise<{ result: T; output: DbmsOutput }> {
  const output: DbmsOutput = { lines: [] };
  const options = { outFormat: driver.OUT_FORMAT_ARRAY, autoCommit: false, maxRows: 1 };
  try {
    await session.execute(enableOutput, {}, options);
  } catch (error) {
    output.message = warning(error);
    return { result: await work(), output };
  }

  try {
    const result = await work();
    try {
      const collected = await session.execute(drainOutput, {
        lines: { dir: driver.BIND_OUT, type: driver.STRING, maxSize: 32767, maxArraySize: 201 },
        amount: { dir: driver.BIND_INOUT, type: driver.NUMBER, val: 201 },
      }, options);
      const lines = collected.outBinds?.lines;
      if (Array.isArray(lines)) {
        let bytes = 0;
        for (const value of lines) {
          const line = String(value ?? '');
          bytes += Buffer.byteLength(line) + 1;
          if (bytes > 128 * 1024 || output.lines.length === 200) {
            output.truncated = true;
            break;
          }
          output.lines.push(line);
        }
      }
    } catch (error) {
      output.message = warning(error);
    }
    return { result, output };
  } finally {
    try {
      await session.execute(disableOutput, {}, options);
    } catch (error) {
      output.message ??= warning(error);
    }
  }
}

function warning(error: unknown): string {
  const code = oracleErrorCode(error);
  return `DBMS_OUTPUT no está disponible en esta sesión.${code ? ` (${code})` : ''}`;
}
