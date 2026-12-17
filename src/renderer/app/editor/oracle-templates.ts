interface OracleTemplate {
  label: string;
  name: string;
  sql: string;
}

const packageSpec = `CREATE OR REPLACE PACKAGE paquete_ejemplo AS
  PROCEDURE ejecutar(p_id IN NUMBER);
END paquete_ejemplo;
/`;
const packageBody = `CREATE OR REPLACE PACKAGE BODY paquete_ejemplo AS
  PROCEDURE ejecutar(p_id IN NUMBER) IS
  BEGIN
    DBMS_OUTPUT.PUT_LINE(p_id);
  END ejecutar;
END paquete_ejemplo;
/`;
const typeSpec = `CREATE OR REPLACE TYPE tipo_ejemplo AS OBJECT (
  id NUMBER,
  MEMBER FUNCTION obtener_id RETURN NUMBER
);`;
const typeBody = `CREATE OR REPLACE TYPE BODY tipo_ejemplo AS
  MEMBER FUNCTION obtener_id RETURN NUMBER IS
  BEGIN
    RETURN SELF.id;
  END obtener_id;
END;
/`;

export const programTemplates: readonly OracleTemplate[] = [
  { label: 'Programa en blanco', name: 'programa.sql', sql: '' },
  { label: 'Función', name: 'funcion.sql', sql: `CREATE OR REPLACE FUNCTION funcion_ejemplo(p_id IN NUMBER) RETURN NUMBER IS
BEGIN
  RETURN p_id;
END funcion_ejemplo;
/` },
  { label: 'Código fuente Java', name: 'fuente_java.sql', sql: `CREATE OR REPLACE AND COMPILE JAVA SOURCE NAMED "Saludo" AS
public class Saludo {
  public static String texto() {
    return "Hola desde Oracle";
  }
}
/` },
  { label: 'Paquete completo', name: 'paquete.pck', sql: `${packageSpec}\n\n${packageBody}` },
  { label: 'Cuerpo de paquete', name: 'cuerpo_paquete.pck', sql: packageBody },
  { label: 'Especificación de paquete', name: 'especificacion_paquete.pck', sql: packageSpec },
  { label: 'Procedimiento', name: 'procedimiento.sql', sql: `CREATE OR REPLACE PROCEDURE procedimiento_ejemplo(p_id IN NUMBER) IS
BEGIN
  DBMS_OUTPUT.PUT_LINE(p_id);
END procedimiento_ejemplo;
/` },
  { label: 'Trigger', name: 'trigger.sql', sql: `CREATE OR REPLACE TRIGGER trigger_ejemplo
  BEFORE INSERT ON tabla_ejemplo
  FOR EACH ROW
BEGIN
  IF :NEW.creado_en IS NULL THEN
    :NEW.creado_en := SYSDATE;
  END IF;
END;
/` },
  { label: 'Tipo con implementación', name: 'tipo.sql', sql: `${typeSpec}\n\n${typeBody}` },
  { label: 'Cuerpo de tipo', name: 'cuerpo_tipo.sql', sql: typeBody },
  { label: 'Especificación de tipo', name: 'especificacion_tipo.sql', sql: typeSpec },
];

export const testTemplate: OracleTemplate = {
  label: 'Prueba PL/SQL', name: 'prueba_plsql.sql', sql: `DECLARE
  l_resultado NUMBER;
BEGIN
  -- Sustituye la expresión por tu llamada de prueba.
  l_resultado := 1 + 1;
  IF l_resultado IS NULL OR l_resultado <> 2 THEN
    RAISE_APPLICATION_ERROR(-20001, 'Resultado inesperado');
  END IF;
  DBMS_OUTPUT.PUT_LINE('Prueba correcta');
END;
/`,
};

export const commandTemplate: OracleTemplate = {
  label: 'Script de comandos Oracle', name: 'comandos.sql', sql: `-- Ejecuta el script completo con el botón Ejecutar script.
SELECT USER AS usuario, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS esquema FROM dual;

-- Agrega aquí las sentencias o bloques PL/SQL en el orden deseado.`,
};

export const objectTemplates: readonly OracleTemplate[] = [
  { label: 'Tabla', name: 'tabla.sql', sql: `CREATE TABLE tabla_ejemplo (
  id NUMBER CONSTRAINT tabla_ejemplo_pk PRIMARY KEY,
  descripcion VARCHAR2(200 CHAR),
  creado_en DATE DEFAULT SYSDATE NOT NULL
);` },
  { label: 'Vista', name: 'vista.sql', sql: `CREATE OR REPLACE VIEW vista_ejemplo AS
SELECT id, descripcion FROM tabla_ejemplo;` },
  { label: 'Vista materializada', name: 'vista_materializada.sql', sql: `CREATE MATERIALIZED VIEW mv_ejemplo
BUILD IMMEDIATE REFRESH COMPLETE ON DEMAND AS
SELECT id, descripcion FROM tabla_ejemplo;` },
  { label: 'Secuencia', name: 'secuencia.sql', sql: `CREATE SEQUENCE secuencia_ejemplo START WITH 1 INCREMENT BY 1 NOCYCLE;` },
  { label: 'Sinónimo', name: 'sinonimo.sql', sql: `CREATE SYNONYM sinonimo_ejemplo FOR tabla_ejemplo;` },
  { label: 'Índice', name: 'indice.sql', sql: `CREATE INDEX indice_ejemplo ON tabla_ejemplo (descripcion);` },
  { label: 'Restricción', name: 'restriccion.sql', sql: `ALTER TABLE tabla_ejemplo ADD CONSTRAINT tabla_ejemplo_ck CHECK (id > 0);` },
  { label: 'Librería', name: 'libreria.sql', sql: `-- Ajusta la ruta de la biblioteca en el servidor de Oracle.
CREATE OR REPLACE LIBRARY libreria_ejemplo AS '/ruta/en/servidor/biblioteca.so';` },
  { label: 'Directorio', name: 'directorio.sql', sql: `-- Ajusta la ruta en el servidor de Oracle.
CREATE DIRECTORY directorio_ejemplo AS '/ruta/en/servidor';` },
  { label: 'Trabajo del Scheduler', name: 'trabajo.sql', sql: `BEGIN
  DBMS_SCHEDULER.CREATE_JOB(
    job_name => 'TRABAJO_EJEMPLO', job_type => 'PLSQL_BLOCK',
    job_action => 'BEGIN NULL; END;',
    repeat_interval => 'FREQ=DAILY;INTERVAL=1', enabled => FALSE
  );
END;
/` },
  { label: 'Cola', name: 'cola.sql', sql: `BEGIN
  DBMS_AQADM.CREATE_QUEUE(queue_name => 'COLA_EJEMPLO', queue_table => 'TABLA_COLA_EJEMPLO');
END;
/` },
  { label: 'Tabla de cola', name: 'tabla_cola.sql', sql: `BEGIN
  DBMS_AQADM.CREATE_QUEUE_TABLE(queue_table => 'TABLA_COLA_EJEMPLO', queue_payload_type => 'RAW');
END;
/` },
];

export const adminTemplates: readonly OracleTemplate[] = [
  { label: 'Usuario', name: 'usuario.sql', sql: `-- Sustituye el marcador por la contraseña elegida antes de ejecutar.
CREATE USER usuario_ejemplo IDENTIFIED BY <CONTRASEÑA>;` },
  { label: 'Rol', name: 'rol.sql', sql: `CREATE ROLE rol_ejemplo;` },
  { label: 'Perfil', name: 'perfil.sql', sql: `CREATE PROFILE perfil_ejemplo LIMIT FAILED_LOGIN_ATTEMPTS 5 PASSWORD_LOCK_TIME 1;` },
  { label: 'Enlace de base de datos', name: 'enlace.sql', sql: `-- Ajusta el usuario remoto y el alias TNS. Sustituye el marcador antes de ejecutar.
CREATE DATABASE LINK enlace_ejemplo CONNECT TO usuario_remoto IDENTIFIED BY <CONTRASEÑA> USING 'ALIAS_TNS';` },
];
