import { utilityProcess } from 'electron';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { OracleClientCheck } from '../../shared/connections';
import { ConnectionError, describeOracleError } from '../errors';

export function checkOracleClient(directory: string): Promise<OracleClientCheck> {
  if (process.platform === 'win32' && directory) validateWindowsClient(directory);
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(__dirname, 'oracle-probe.cjs'), [directory], {
      serviceName: 'Comprobación de Oracle Instant Client',
      stdio: 'ignore',
    });
    const timeout = setTimeout(() => {
      reject(new ConnectionError('La comprobación de Oracle Client superó el tiempo de espera.'));
      child.kill();
    }, 12_000);
    child.once('message', (value: unknown) => {
      clearTimeout(timeout);
      if (value && typeof value === 'object' && 'version' in value && typeof value.version === 'string'
        && /^\d+(?:\.\d+){1,5}$/.test(value.version) && value.version.length <= 32) {
        resolve({ version: value.version });
      } else {
        reject(describeOracleError(value));
      }
      child.kill();
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new ConnectionError('La comprobación de Oracle Client terminó sin respuesta.'));
    });
  });
}

function validateWindowsClient(directory: string): void {
  let file: number | undefined;
  try {
    file = openSync(join(directory, 'oci.dll'), 'r');
    const stat = fstatSync(file);
    const dos = Buffer.alloc(64);
    if (!stat.isFile() || readSync(file, dos, 0, dos.length, 0) !== dos.length || dos.readUInt16LE(0) !== 0x5a4d) {
      throw new Error('Invalid DOS header');
    }
    const start = dos.readUInt32LE(60);
    const pe = Buffer.alloc(6);
    if (start > stat.size - pe.length || readSync(file, pe, 0, pe.length, start) !== pe.length || pe.readUInt32LE(0) !== 0x4550) {
      throw new Error('Invalid PE header');
    }
    if (pe.readUInt16LE(4) !== 0x8664) throw new ConnectionError('oci.dll debe pertenecer a Oracle Instant Client para Windows x64.');
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('Selecciona la carpeta de Oracle Instant Client Basic que contiene un archivo oci.dll válido.');
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
