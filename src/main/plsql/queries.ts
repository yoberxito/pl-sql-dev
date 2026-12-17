export const source = `
  SELECT line AS "line", text AS "text"
  FROM sys.all_source WHERE owner=:owner AND name=:name AND type=:kind ORDER BY line`;

export const errors = `
  SELECT line AS "line", position AS "column", attribute AS "severity", text AS "message"
  FROM sys.all_errors WHERE owner=:owner AND name=:name AND type=:kind ORDER BY sequence`;

export const status = `
  SELECT status AS "status" FROM sys.all_objects
  WHERE owner=:owner AND object_name=:name AND object_type=:kind AND subobject_name IS NULL`;

export const editionable = `
  SELECT editionable AS "editionable" FROM sys.all_objects
  WHERE owner=:owner AND object_name=:name AND object_type=:kind AND subobject_name IS NULL`;

export const routines = `
  SELECT p.subprogram_id AS "id", NVL(p.procedure_name, p.object_name) AS "name", p.overload AS "overload"
  FROM sys.all_procedures p
  WHERE p.owner=:owner AND p.object_name=:name AND p.object_type=:kind
    AND ((:kind='PACKAGE' AND p.procedure_name IS NOT NULL) OR (:kind='PROCEDURE' AND p.procedure_name IS NULL))
  ORDER BY p.procedure_name, p.subprogram_id`;

export const argumentsByObject = `
  SELECT subprogram_id AS "id", argument_name AS "name", position AS "position",
         data_type AS "type", in_out AS "direction", defaulted AS "defaulted", type_owner AS "typeOwner", type_name AS "typeName"
  FROM sys.all_arguments
  WHERE owner=:owner AND data_level=0
    AND ((:kind='PACKAGE' AND package_name=:name) OR (:kind IN ('PROCEDURE','FUNCTION') AND package_name IS NULL AND object_name=:name))
  ORDER BY subprogram_id, sequence`;
