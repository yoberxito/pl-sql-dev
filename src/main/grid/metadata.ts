export const heapTable = `
  SELECT o.object_id AS "objectId", TO_CHAR(o.last_ddl_time,'YYYYMMDDHH24MISS') AS "lastDdl", t.owner AS "owner", t.table_name AS "name",
         CASE WHEN t.iot_type IS NULL AND t.cluster_name IS NULL THEN 'Y' ELSE 'N' END AS "rowidAllowed"
  FROM sys.all_tables t JOIN sys.all_objects o
    ON o.owner=t.owner AND o.object_name=t.table_name AND o.object_type='TABLE' AND o.subobject_name IS NULL
  WHERE t.owner=NVL(:owner,SYS_CONTEXT('USERENV','CURRENT_SCHEMA')) AND t.table_name=:name
    AND t.nested='NO'
    AND NOT EXISTS (SELECT 1 FROM sys.all_external_tables e WHERE e.owner=t.owner AND e.table_name=t.table_name)`;

export const tableColumns = `
  SELECT column_id AS "columnId", column_name AS "name", data_type AS "oracleType", nullable AS "nullable", virtual_column AS "virtual",
         data_precision AS "precision", data_scale AS "scale",
         data_length AS "byteLength", char_length AS "charLength", char_used AS "charUsed"
  FROM sys.all_tab_cols
  WHERE owner=:owner AND table_name=:name AND hidden_column='NO'
  ORDER BY column_id`;

export const primaryKey = `
  SELECT cc.column_name AS "name"
  FROM sys.all_constraints c JOIN sys.all_cons_columns cc
    ON cc.owner=c.owner AND cc.constraint_name=c.constraint_name AND cc.table_name=c.table_name
  WHERE c.owner=:owner AND c.table_name=:name AND c.constraint_type='P' AND c.status='ENABLED'
  ORDER BY cc.position`;

export const resolveRelation = `
  DECLARE
    part2 VARCHAR2(512);
    partType NUMBER;
  BEGIN
    SYS.DBMS_UTILITY.NAME_RESOLVE(:reference, 0, :owner, :name, part2,
      :databaseLink, partType, :objectId);
    IF part2 IS NOT NULL THEN
      :objectId := NULL;
    END IF;
  END;`;
