import { oracleErrorCode } from '../errors';

const directory = process.argv[2] ?? '';
try {
  const oracle = require('oracledb') as {
    initOracleClient(options: { libDir?: string }): void;
    readonly thin: boolean;
    readonly oracleClientVersionString: string;
  };
  oracle.initOracleClient(directory ? { libDir: directory } : {});
  if (oracle.thin) throw new Error('Oracle Client unavailable');
  process.parentPort.postMessage({ version: oracle.oracleClientVersionString });
} catch (error) {
  process.parentPort.postMessage({ code: oracleErrorCode(error) });
}
