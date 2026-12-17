export class ConnectionError extends Error {}

const lostCodes = new Set(['DPI-1010', 'DPI-1080', 'NJS-003', 'NJS-500', 'NJS-501',
  'ORA-00028', 'ORA-01012', 'ORA-01033', 'ORA-01034', 'ORA-03113', 'ORA-03114', 'ORA-03135',
  'ORA-12153', 'ORA-12537', 'ORA-12547', 'ORA-12570', 'ORA-12571']);

export function lostConnection(error: unknown): boolean {
  const code = oracleErrorCode(error);
  return !!code && lostCodes.has(code);
}

export function ipcMessage(error: unknown): string {
  if (error instanceof ConnectionError) return error.message;
  return oracleErrorCode(error) ? oracleMessage(error) : 'No se pudo completar la operación.';
}

export function oracleErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    && /^(ORA|DPI|NJS)-\d{3,5}$/.test(error.code) ? error.code : undefined;
}

export function describeOracleError(error: unknown): ConnectionError {
  return new ConnectionError(oracleMessage(error));
}

export function oracleCompilationError(error: unknown): boolean {
  const code = oracleErrorCode(error);
  return code === 'ORA-24344' || code === 'NJS-700';
}

export function oracleMessage(error: unknown): string {
  if (error instanceof ConnectionError) return error.message;
  const code = oracleErrorCode(error);
  if (lostConnection(error)) return `${code}: Se perdió la sesión Oracle. Verifica el resultado de la última operación y vuelve a conectar.`;
  const explanations: Record<string, string> = {
    'DPI-1047': 'Oracle Client no se pudo cargar. Revisa la carpeta, la arquitectura y las bibliotecas del sistema.',
    'DPI-1072': 'La versión de Oracle Client no es compatible con este driver.',
    'ORA-00001': 'Ya existe un valor para una restricción única.',
    'ORA-00904': 'Identificador Oracle inválido.',
    'ORA-01013': 'Oracle canceló la operación.',
    'ORA-01008': 'Faltan valores para los parámetros bind.',
    'ORA-01400': 'Una columna obligatoria recibió NULL.',
    'ORA-02290': 'Un valor incumple una restricción CHECK.',
    'ORA-02291': 'La clave foránea no tiene una fila referenciada.',
    'ORA-02292': 'Hay filas dependientes de la clave.',
    'ORA-06550': 'Oracle detectó un error al procesar el bloque PL/SQL.',
    'ORA-00942': 'El objeto o la vista del diccionario no está accesible para esta sesión.',
    'ORA-01031': 'La sesión no tiene permisos suficientes.',
    'ORA-01017': 'Oracle rechazó el usuario o la contraseña.',
    'ORA-12170': 'La conexión con Oracle superó el tiempo de espera.',
    'ORA-12505': 'El listener de Oracle no reconoce el SID.',
    'ORA-12154': 'Oracle no pudo resolver el alias TNS. Revisa tnsnames.ora y TNS_ADMIN.',
    'ORA-12514': 'El listener de Oracle no reconoce el Service Name.',
    'ORA-12541': 'No se encontró un listener Oracle en el host y puerto indicados.',
    'ORA-28000': 'La cuenta Oracle está bloqueada.',
    'ORA-24344': 'Oracle recibió la definición con errores de compilación.',
    'NJS-700': 'Oracle recibió la definición con errores de compilación.',
  };
  const message = code ? explanations[code] ?? 'Falló la operación con Oracle.' : 'Falló la operación con Oracle.';
  return code ? `${code}: ${message}` : message;
}
