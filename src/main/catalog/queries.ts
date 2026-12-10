import { OBJECT_KINDS } from '../../shared/catalog';

const kinds = OBJECT_KINDS.map(kind => `'${kind}'`).join(', ');
const objectFields = 'owner AS "owner", object_name AS "name", object_type AS "kind", status AS "status"';

export const schemas = `
  SELECT owner AS "owner"
  FROM (
    SELECT owner FROM sys.all_objects
    WHERE object_type IN (${kinds}) AND subobject_name IS NULL
    UNION
    SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM sys.dual
  )
  ORDER BY NLSSORT(owner, 'NLS_SORT=BINARY')`;

export const objects = `
  SELECT ${objectFields}
  FROM sys.all_objects
  WHERE owner = :owner AND object_type = :kind AND subobject_name IS NULL
  ORDER BY object_name, object_id`;

export const search = `
  SELECT ${objectFields}
  FROM sys.all_objects
  WHERE object_type IN (${kinds}) AND subobject_name IS NULL
    AND INSTR(UPPER(object_name), UPPER(:term)) > 0
  ORDER BY owner, object_type, object_name, object_id`;

export const objectInfo = `
  SELECT ${objectFields}
  FROM sys.all_objects
  WHERE owner = :owner AND object_name = :name AND object_type = :kind AND subobject_name IS NULL`;

export const columns = `
  SELECT column_name AS "name", data_type AS "dataType", data_type_owner AS "typeOwner",
         data_length AS "length", char_length AS "charLength", char_used AS "charSemantics",
         data_precision AS "precision", data_scale AS "scale", nullable AS "nullable"
  FROM sys.all_tab_columns
  WHERE owner = :owner AND table_name = :name
  ORDER BY column_id, column_name`;

export const constraints = `
  SELECT c.constraint_name AS "name", c.constraint_type AS "type", c.status AS "status",
         cols.column_name AS "column", c.r_owner AS "referencedOwner",
         ref.table_name AS "referencedTable", c.r_constraint_name AS "referencedKey",
         refcols.column_name AS "referencedColumn"
  FROM sys.all_constraints c
  LEFT JOIN sys.all_cons_columns cols
    ON cols.owner = c.owner AND cols.constraint_name = c.constraint_name AND cols.table_name = c.table_name
  LEFT JOIN sys.all_constraints ref
    ON ref.owner = c.r_owner AND ref.constraint_name = c.r_constraint_name
  LEFT JOIN sys.all_cons_columns refcols
    ON refcols.owner = ref.owner AND refcols.constraint_name = ref.constraint_name
    AND refcols.table_name = ref.table_name AND refcols.position = cols.position
  WHERE c.owner = :owner AND c.table_name = :name
  ORDER BY c.constraint_name, cols.position`;

const indexFields = `
  SELECT i.owner AS "owner", i.index_name AS "name", i.table_owner AS "tableOwner",
         i.table_name AS "tableName", i.index_type AS "type", i.uniqueness AS "uniqueness",
         cols.column_name AS "column", cols.descend AS "direction"
  FROM sys.all_indexes i
  LEFT JOIN sys.all_ind_columns cols
    ON cols.index_owner = i.owner AND cols.index_name = i.index_name
    AND cols.table_owner = i.table_owner AND cols.table_name = i.table_name`;

export const tableIndexes = `${indexFields}
  WHERE i.table_owner = :owner AND i.table_name = :name
  ORDER BY i.owner, i.index_name, cols.column_position`;

export const indexDetails = `${indexFields}
  WHERE i.owner = :owner AND i.index_name = :name
  ORDER BY cols.column_position`;

export const ddl = `SELECT sys.dbms_metadata.get_ddl(:kind, :name, :owner) AS "ddl" FROM sys.dual`;

export function paginate(sql: string): string {
  return `
    SELECT paged.*
    FROM (
      SELECT ordered_rows.*, ROWNUM AS "catalogRow"
      FROM (${sql}) ordered_rows
      WHERE ROWNUM <= :upperBound
    ) paged
    WHERE paged."catalogRow" > :pageStart
    ORDER BY paged."catalogRow"`;
}

export const completionTables = `
  SELECT "name", "owner", "kind"
  FROM (
    SELECT object_name AS "name", owner AS "owner", object_type AS "kind"
    FROM sys.all_objects
    WHERE object_type IN ('TABLE', 'VIEW') AND subobject_name IS NULL
      AND (:owner IS NULL OR owner = :owner)
      AND (:prefix IS NULL OR INSTR(UPPER(object_name), UPPER(:prefix)) = 1)
    ORDER BY CASE WHEN owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') THEN 0 ELSE 1 END,
             object_name, owner, object_id
  )
  WHERE ROWNUM <= 50`;

export const completionColumns = `
  SELECT "name", "owner", "kind"
  FROM (
    SELECT column_name AS "name", owner AS "owner", 'COLUMN' AS "kind"
    FROM sys.all_tab_columns
    WHERE owner = NVL(:owner, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')) AND table_name = :tableName
      AND (:prefix IS NULL OR INSTR(UPPER(column_name), UPPER(:prefix)) = 1)
    ORDER BY column_id, column_name
  )
  WHERE ROWNUM <= 50`;
