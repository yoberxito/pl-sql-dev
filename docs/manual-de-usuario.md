# Manual de usuario de SQL Studio

## Conecta y abre un editor

1. Abre **Explorador → Conexiones**, agrega un perfil y usa **Configurar cliente…** si necesitas seleccionar Oracle Instant Client.
2. Después de probar y guardar el perfil, abre su menú y elige **Conectar**. Selecciona la sesión en **Objetos**. Marca como **Producción** los perfiles que apuntan a ese entorno.
3. Abre **Nueva consulta** y escribe SQL. Usa **Ejecutar** para la selección o la sentencia bajo el cursor y **Ejecutar script** para todo el contenido. Completa los parámetros bind cuando aparezca el formulario.
4. Revisa **Resultados** y **Mensajes**. Usa **Cancelar ejecución** para detener un script y **COMMIT** o **ROLLBACK** para resolver los cambios pendientes de su sesión. Oracle puede confirmar implícitamente una transacción al ejecutar DDL.

## Explora objetos y desarrolla PL/SQL

En **Objetos**, expande un esquema para explorar tablas, vistas, paquetes, procedimientos y otros objetos. Desde su menú puedes describir el objeto y generar su DDL si la sesión tiene permiso. **Herramientas → Búsqueda global** busca por nombre o por línea en el código fuente visible.

En un programa PL/SQL, abre el código desde el menú del objeto. En un paquete puedes alternar entre **Especificación** y **Cuerpo** en la misma pestaña. Pulsa **▶ Compilar objeto** para compilar la sección activa y selecciona un diagnóstico para ir a su línea y columna. Con **Ejecutar procedimiento…** puedes proporcionar parámetros escalares IN e IN OUT y revisar los valores OUT.

Para un archivo `.pck` local, abre **Archivo → Abrir**, elige la sesión y pulsa **▶ Compilar paquete**. Guarda la especificación primero y el cuerpo después en el archivo. Usa `/` en una línea aparte al final de cada definición. El registro de **Mensajes** muestra el resultado de cada definición y detiene el script tras el primer fallo de compilación. Haz clic en la línea del diagnóstico para localizar el error. El progreso indica cuántas definiciones terminaron. Oracle compila cada definición completa, incluidas las rutinas que contiene.

Desde el menú contextual de una tabla, **Diagrama de relaciones** muestra sus claves foráneas con las columnas de destino visibles para tu sesión.

## Crea archivos y planes de trabajo

- **Archivo → Nuevo** abre consultas, pruebas PL/SQL, scripts y plantillas para programas y objetos Oracle. Revisa los nombres, la versión del servidor y los permisos de la sesión antes de ejecutar el código de ejemplo.
- **Archivo → Archivos recientes** reabre archivos `.sql` y `.pck`. **Guardar todos los archivos** guarda los borradores locales y pide un destino para cada archivo nuevo. Los objetos conectados se actualizan con **Compilar objeto**.
- **Archivo → Plan de trabajo** guarda las pestañas y sus posiciones en un archivo `.sqlwork`. Al abrirlo se crean copias editables junto a las pestañas abiertas. El plan contiene los textos SQL y PL/SQL, sin conexiones activas ni rutas autorizadas para sobrescribir los archivos originales.

## Edita datos y transfiere archivos

Para editar datos, abre una tabla verificable con clave primaria o ROWID desde **Objetos**. Puedes agregar filas, editar celdas, pegar datos tabulados o marcar filas para eliminar. **Previsualizar cambios** muestra el lote y **Confirmar y aplicar** lo ejecuta en la transacción de la sesión.

Para actualizar registros e insertar los sobrantes en un solo pegado, abre el candado, haz clic en la primera celda de destino y usa Ctrl+V. El bloque sigue el orden visible de la grilla y la vista previa distingue las actualizaciones de las filas nuevas. Pulsa **COMMIT** y luego **Aplicar y confirmar (COMMIT)** para guardar el lote y los demás cambios pendientes de esa sesión. **ROLLBACK** revierte la transacción y descarta el borrador.

**Archivo → Importar Excel o CSV** permite asignar columnas, validar filas y elegir la política de importación. Revisa los errores antes de confirmar y decide si haces COMMIT o ROLLBACK. Desde la grilla, **Exportar** guarda los datos disponibles o seleccionados en Excel, CSV, JSON e INSERT, o genera un CREATE TABLE a partir de los metadatos visibles.

## Usa las herramientas y recupera tu trabajo

- **Explain Plan** estima el plan para la sentencia actual. **DBMS_OUTPUT** muestra los mensajes del código PL/SQL si activas la captura antes de ejecutarlo.
- **Historial SQL** y **Consultas favoritas** permiten abrir consultas en pestañas nuevas. Pausa el historial antes de ejecutar SQL con literales sensibles.
- **Comparar estructuras** lista diferencias entre dos tablas. **Monitor de sesiones** requiere acceso a `SYS.V_$SESSION`.
- Usa **Ver** para controlar los paneles y el tema. En **Edición → Atajos de teclado** puedes personalizar las combinaciones. SQL Studio recupera la distribución y los borradores.
- Si aparece **Sesión perdida**, usa **Reconectar**. Comprueba qué ocurrió con la última operación de Oracle antes de repetirla.

Consulta la [guía de instalación](instalacion.md) para los requisitos, la configuración de Oracle y el directorio que conserva los datos.
