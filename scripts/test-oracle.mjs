import assert from 'node:assert/strict';
import oracle from 'oracledb';

const { SQL_STUDIO_ORACLE_USER: user, SQL_STUDIO_ORACLE_PASSWORD: password,
  SQL_STUDIO_ORACLE_CONNECT_STRING: connectString, SQL_STUDIO_ORACLE_CLIENT_DIR: libDir } = process.env;

if (!user || !password || !connectString) {
  console.log('OMITIDA: configura SQL_STUDIO_ORACLE_USER, SQL_STUDIO_ORACLE_PASSWORD y SQL_STUDIO_ORACLE_CONNECT_STRING para probar Oracle real.');
} else {
  let connection;
  let cursor;
  try {
    oracle.initOracleClient(libDir ? { libDir } : {});
    assert.equal(oracle.thin, false);
    connection = await oracle.getConnection({ user, password, connectString });
    const result = await connection.execute('SELECT LEVEL FROM sys.dual CONNECT BY LEVEL <= 60', {}, {
      autoCommit: false, resultSet: true, fetchArraySize: 25, prefetchRows: 0,
    });
    cursor = result.resultSet;
    for (const count of [25, 25, 10, 0]) assert.equal((await cursor.getRows(25)).length, count);
    console.log(`OK: Oracle real ${connection.oracleServerVersionString} en modo Thick, cuatro lecturas de cursor.`);
  } catch (error) {
    const code = /^[A-Z]{3}-\d{3,5}$/.test(error?.code ?? '') ? error.code : 'ERROR';
    console.error(`Falló la comprobación de Oracle Thick (${code}).`);
    process.exitCode = 1;
  } finally {
    for (const resource of [cursor, connection]) {
      try { await resource?.close(); }
      catch { process.exitCode = 1; console.error('No se pudo cerrar un recurso de Oracle.'); }
    }
  }
}
