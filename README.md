# SQL Studio

Aplicación de escritorio para desarrollo SQL y PL/SQL en Oracle. El espacio de trabajo reúne conexiones y objetos de Oracle con un editor SQL y PL/SQL basado en Monaco. El alcance de las 12 fases está en [ROADMAP.md](ROADMAP.md).

## Desarrollo

Requiere Node.js 22.12 o superior dentro de la rama 22 y npm. El destino de distribución es Windows 10/11 x64. También se puede desarrollar en Linux con las bibliotecas de escritorio requeridas por Electron y una sesión gráfica.

```sh
npm ci
npm run dev
```

El modo de desarrollo usa Angular en `127.0.0.1:4200`. Angular recompila el renderer al editarlo. Para ver el cambio, recarga la ventana con Ctrl+R. Reinicia el comando al editar Main o Preload.

| Comando | Resultado |
| --- | --- |
| `npm run build` | Verifica los tipos de Electron y compila Electron y Angular a `dist/`. |
| `npm start` | Abre la compilación local de escritorio. Ejecuta primero `npm run build`. |
| `npm run test:unit` | Pruebas unitarias de validación IPC, errores, confirmaciones, cursores y cancelación. |
| `npm run test:oracle` | Comprobación opcional con una instancia Oracle real en modo Thick. El comando indica si quedó omitida. |
| `npm test` | Compila, abre una ventana de Electron, comprueba Angular, el IPC, las pestañas, los paneles, el tema y la restauración de la distribución. Verifica también una escritura y lectura en SQLite en memoria. También verifica los flujos de conexión, exploración y autocompletado con un driver Oracle simulado, y prueba el editor, la recuperación, el acceso a archivos y el motor SQL con transacciones simuladas, la grilla, las transferencias y el desarrollo PL/SQL. |
| `npm run package:win` | Genera el instalador NSIS x64 en `release/`. Ejecuta este comando en Windows x64 para preparar la distribución. |

## Distribución para Windows

La versión 0.2.8 genera `SQL-Studio-Setup-0.2.8-x64.exe` en `release/`. El instalador incluye accesos directos y desinstalador. Consulta los requisitos de Oracle y el procedimiento de actualización. [Instalación](docs/instalacion.md)

[Manual de usuario](docs/manual-de-usuario.md) · [Notas de versión](CHANGELOG.md)

## Espacio de trabajo

- Crea consultas desde **Archivo**, la barra de herramientas o `Ctrl+N`. Cada pestaña tiene su propio documento y su historial de edición.
- Usa **Ver** o la barra de herramientas para mostrar u ocultar el explorador y los resultados, o cambiar de tema.
- Arrastra los separadores para ajustar los paneles. También puedes enfocarlos con Tab y usar las flechas. **Ventana → Restablecer distribución** recupera los tamaños y la visibilidad predeterminados.
- El tema y los paneles se recuerdan al volver a abrir la aplicación. Electron guarda por separado el tamaño, la posición y el estado maximizado de la ventana. El editor recupera las pestañas y sus borradores desde el perfil local al volver a abrir SQL Studio.
- El explorador muestra los perfiles, las sesiones activas y sus esquemas visibles. Las consultas se ejecutan en la sesión seleccionada en **Objetos**.

## Arquitectura

| Ruta | Responsabilidad |
| --- | --- |
| `src/main/` | Ciclo de vida de Electron, ventanas, validación IPC y acceso a servicios nativos. |
| `src/preload/` | API de escritorio tipada mediante `contextBridge`. |
| `src/renderer/` | Interfaz Angular 18 standalone con Angular Material e iconos Lucide. |
| `src/shared/` | Contratos IPC compartidos sin dependencias de runtime. |

La ventana usa aislamiento de contexto, sandbox y una política de seguridad de contenido. Angular recibe por IPC la versión de escritorio, los perfiles sin contraseñas, el estado de las sesiones y los metadatos del catálogo. SQLite se proporciona con `node:sqlite` en el proceso principal. Monaco y su worker se cargan localmente. AG Grid Community muestra los resultados y permite editar tablas identificadas. ExcelJS lee y escribe archivos XLSX.

## Conexiones Oracle

En **Explorador → Conexiones**, usa **+** para crear un perfil. Introduce el nombre, host, puerto, usuario y el destino **SID**, **Service Name** o **Alias TNS**. Usa **Probar conexión** para autenticar y cerrar una sesión temporal antes de guardar. El menú de cada perfil permite conectar, desconectar, editar o eliminar. Desconecta el perfil antes de editarlo. Al eliminar un perfil activo, SQL Studio cierra su sesión.

Para usar un `tnsnames.ora` local, elige **Alias TNS** como tipo de destino. SQL Studio lista los alias de `TNS_ADMIN`, o busca `network/admin/tnsnames.ora` en la carpeta de Instant Client seleccionada y en `ORACLE_HOME`. En Windows, si esas rutas no contienen el archivo, busca también los Oracle Home x64 registrados. Abre **Base de datos (alias TNS)** para ver la lista completa del archivo detectado. Selecciona una entrada y pulsa **Probar conexión**. Para introducir otro alias, usa **Escribir alias**. Oracle Client resuelve el alias con su configuración habitual, incluidos los alias de archivos referenciados mediante `IFILE`, que puedes escribir manualmente. Si el archivo está en otra carpeta, configura `TNS_ADMIN` con su ruta absoluta y vuelve a abrir SQL Studio.

Las sesiones de los perfiles son independientes. Si eliges **Recordar contraseña**, Electron cifra la credencial con el almacén del sistema mediante `safeStorage` (DPAPI en Windows, Keychain en macOS o un almacén de escritorio compatible en Linux). La contraseña se escribe en el archivo de perfiles únicamente como un valor cifrado. Si el almacén seguro no está disponible, deja desmarcada la opción e introduce la contraseña al conectar. Desmarcarla al editar elimina la credencial guardada. Cambiar el usuario o el destino requiere volver a introducir la contraseña para guardarla.

### Oracle Instant Client

Instala Oracle Instant Client Basic de la misma arquitectura que SQL Studio. Para **Oracle Database 11.2.0.4**, una opción es **Instant Client 19c x64**. Comprueba la matriz de interoperabilidad de Oracle para el parche exacto del servidor y del cliente, también para versiones posteriores.

- En Windows, instala el redistribuible de Visual C++ requerido por el cliente. Usa **Configurar cliente…** para elegir la carpeta que contiene `oci.dll` y comprobar su carga antes de guardar el perfil.
- En Linux, registra las bibliotecas del cliente con el cargador del sistema o configura `LD_LIBRARY_PATH` antes de iniciar Electron, incluso si seleccionas la carpeta desde la aplicación.
- Deja la carpeta vacía si el cliente ya está disponible para el cargador del sistema. El primer intento que carga el cliente fija su ubicación para todo el proceso. Reinicia SQL Studio para usar otra instalación.

El proceso principal llama a `oracledb.initOracleClient()` antes de abrir la primera sesión. La comprobación automatizada usa un driver simulado para verificar la inicialización y los descriptores SID y Service Name. La validación de interoperabilidad requiere ejecutar **Probar conexión** con un cliente y un servidor Oracle reales.

## Explorador de esquemas

En **Objetos**, despliega un paquete para ver sus fuentes y las rutinas de la especificación y del cuerpo. Selecciona una rutina para ir a su código en la pestaña del paquete. Al desplegar un procedimiento o una función independiente, aparecen su código fuente y los parámetros visibles. Las funciones muestran también su tipo de retorno cuando Oracle lo informa.

Conecta un perfil y selecciona la **Sesión** en **Objetos**. Expande un esquema y una categoría para cargar sus objetos. El árbol incluye tablas, vistas, paquetes, procedimientos, funciones, secuencias, triggers, índices y sinónimos. La búsqueda encuentra coincidencias literales en el nombre, sin distinguir mayúsculas, en los esquemas visibles de la sesión. Las listas muestran hasta 60 elementos por página.

Haz clic en un objeto para ver su descripción, o abre el menú contextual con el botón derecho o **···**. Las tablas y vistas muestran las columnas y restricciones visibles, con referencias de claves cuando el diccionario las expone. Las tablas y los índices incluyen los detalles disponibles del índice. Puedes actualizar una categoría desde su menú o actualizar el explorador completo desde su encabezado.

**Generar DDL** usa `SYS.DBMS_METADATA.GET_DDL` en la sesión seleccionada. Cuando Oracle concede acceso, puedes revisar el resultado y abrirlo en una pestaña SQL. Las vistas `ALL_*` y `DBMS_METADATA` aplican los permisos de esa sesión. Poder ver un objeto en el árbol no garantiza que el servidor permita obtener su DDL.

## Editor SQL y PL/SQL

Cada pestaña tiene su propio modelo Monaco, numeración, historial de deshacer y posición de edición. El editor resalta Oracle SQL y PL/SQL. Las sugerencias de palabras reservadas están disponibles sin conexión. Con una sesión seleccionada en **Objetos**, Monaco también consulta las tablas, vistas y columnas visibles para esa sesión. Se admiten referencias directas como `HR.EMPLOYEES` y alias como `e.EMPLOYEE_ID` en una consulta con `FROM HR.EMPLOYEES e`.

Usa **Archivo** para abrir, guardar o guardar como. Se admiten archivos `.sql` y `.pck` de hasta 2 MiB. Los archivos `.sql` usan UTF-8. Los paquetes también admiten Windows-1252 y UTF-16 con marca de codificación. Si un archivo abierto cambia externamente, SQL Studio pide volver a abrirlo o guardarlo con otro destino antes de escribir.

| Acción | Atajo predeterminado |
| --- | --- |
| Nueva consulta / abrir archivo | Ctrl+N / Ctrl+O |
| Guardar / guardar como | Ctrl+S / Ctrl+Mayús+S |
| Buscar / reemplazar | Ctrl+F / Ctrl+H |
| Formatear / autocompletar | Ctrl+Mayús+F / Ctrl+Espacio |
| Reabrir pestaña cerrada durante la sesión | Ctrl+Mayús+T |

Cambia las combinaciones desde **Edición → Atajos de teclado**. En macOS también puedes usar Cmd. SQL Studio guarda periódicamente los borradores de las pestañas abiertas, sus archivos asociados y la pestaña activa en el perfil local. La recuperación admite hasta 100 pestañas y 24 MiB por sesión. La acción de reabrir pestañas cerradas conserva hasta seis pestañas durante la sesión actual.

## Ejecución SQL y transacciones

Conecta un perfil y selecciónalo en **Objetos**. **Ejecutar** usa el texto seleccionado o la sentencia bajo el cursor. **Ejecutar script** recorre la pestaña completa en orden. Termina SQL con `;` y separa los bloques PL/SQL y las definiciones de programas con `/` en una línea propia, conservando el punto y coma final del bloque. La última unidad PL/SQL se puede ejecutar sin la línea `/`. La barra aislada funciona como delimitador y no repite la sentencia anterior. Los comandos propios de SQL*Plus, como `SET SERVEROUTPUT`, `DEFINE` y `@archivo.sql`, quedan fuera de este motor.

Cuando hay marcadores como `:cliente` o `:1`, el diálogo pide valores bind de texto, número o NULL. Admite parámetros IN, OUT e IN OUT de texto y número. El mismo nombre reutiliza su configuración en las sentencias del script. El motor admite hasta 100 sentencias y 2 MiB por ejecución.

Cada perfil conectado tiene su propia sesión Oracle. Las pestañas que ejecutan en el mismo perfil comparten su transacción. El motor usa `autoCommit: false`. Usa **COMMIT** para confirmar o **ROLLBACK** para deshacer los cambios pendientes de ese perfil. Oracle puede hacer un COMMIT implícito antes del DDL y otro después si tiene éxito. SQL Studio pide confirmación cuando identifica DDL directo. El DDL dinámico y los COMMIT dentro de PL/SQL también obedecen las reglas de Oracle.

El script se detiene en el primer error. **Cancelar ejecución** solicita la interrupción de la llamada activa y evita que se inicien más sentencias. El error o la cancelación no ejecutan un ROLLBACK automático de las sentencias previas. Revisa el estado antes de confirmar o deshacer.

**Resultados** muestra una vista previa de SELECT, las filas afectadas, los valores de salida y el tiempo por sentencia. **Mensajes** conserva el estado y los mensajes ORA de cada sentencia ejecutada. La vista previa muestra hasta 200 filas por sentencia y 600 por ejecución, con un presupuesto adicional de 750 000 bytes para filas y valores de salida.

La barra inferior muestra la operación activa y su tiempo transcurrido. Los scripts muestran el porcentaje de sentencias procesadas, la línea actual y un registro en vivo en **Mensajes**. Las consultas individuales muestran la espera de Oracle. **Compilar objeto** muestra el avance por etapas, incluida la lectura de diagnósticos.


## Grilla de resultados

Los resultados se pueden ordenar y filtrar por columna. En **Filas por página**, elige **Todas** y desplázate hacia el final para traer más registros de una consulta `SELECT` ejecutada por separado. La grilla muestra la cantidad cargada y deja disponible **Cargar más** si estás usando filtros. La carga continua admite hasta 50.000 filas o 64 MiB por resultado. Para ampliar un `FOR UPDATE` truncado, confirma que quieres volver a ejecutar el `SELECT`, que puede bloquear todas las filas coincidentes. Los scripts con múltiples sentencias mantienen la vista previa limitada. Selecciona filas con las casillas o un rango de celdas con **Mayús + clic**. **Copiar** y **Pegar**, o Ctrl+C y Ctrl+V dentro de la grilla, intercambian texto tabulado con Excel, incluidas celdas entrecomilladas con saltos de línea.

Para editar, abre **Editar datos de la tabla** desde el catálogo o desde un resultado directo `SELECT * FROM esquema.tabla`. La aplicación abre una vista nueva de la tabla y comprueba su identidad en el diccionario. Las consultas con joins, agregaciones o proyecciones personalizadas se muestran en modo de solo lectura. La edición usa la clave primaria completa o un ROWID físico de una tabla elegible. La clave primaria puede indicarse al insertar y queda fija al actualizar.

Pulsa el candado **Desbloquear edición** para preparar cambios en la grilla. Edita una celda con doble clic y confirma el valor con Enter. Para pegar desde Excel, selecciona una fila existente y pulsa **Pegar**, o haz clic en la primera celda de destino y usa Ctrl+V. El bloque actualiza las filas existentes según el orden visible e inserta las filas sobrantes cuando el resultado está completo. Si el resultado está truncado, acota la consulta para poder pegar el bloque completo. Para insertar todas las filas del bloque, empieza con **Agregar fila** y pega en esa fila nueva. El límite es de 200 filas por lote. La grilla indica qué columnas protegidas omitió y las demás conservan su posición. Usa **Eliminar** para marcar las filas seleccionadas.

Al pegar, una celda vacía o `\N` se interpreta como NULL y una fecha `DD/MM/AAAA` se convierte al formato Oracle de la grilla en columnas DATE. Usa punto decimal para NUMBER, `AAAA-MM-DDTHH:MM:SS` para DATE y hasta nueve decimales para TIMESTAMP sin zona horaria. DATE también admite la fecha sola. Los CLOB pequeños se editan como texto y los BLOB como hexadecimal sin prefijo, hasta 8 KiB por valor. Las celdas truncadas y los tipos de columna que no se pueden verificar quedan protegidos.

Para guardar en un solo paso, pulsa **COMMIT**. Si hay cambios en la grilla, se abre la vista previa con **Aplicar y confirmar (COMMIT)**. La acción guarda el lote y los demás cambios pendientes de la misma sesión. **Previsualizar cambios → Confirmar y aplicar** ejecuta el lote y deja la transacción abierta. El proceso principal verifica las filas y usa binds. Si falla una operación, revierte el lote al SAVEPOINT y conserva los cambios pendientes previos de la sesión. Tras **COMMIT** o **ROLLBACK**, pulsa **Actualizar** para volver a consultar.

Un `SELECT * FROM tabla c WHERE … FOR UPDATE` ejecutado por separado abre los resultados en modo editable si SQL Studio puede verificar la tabla y su clave primaria o ROWID. También admite sinónimos que Oracle resuelva a una tabla local. **Agregar fila** y **Eliminar** preparan cambios para su confirmación. **Actualizar** vuelve a consultar con el mismo filtro y parámetros en la misma sesión. Si una fila nueva queda fuera del filtro, deja de aparecer al actualizar. Usa **COMMIT** o **ROLLBACK** para cerrar la transacción y liberar los bloqueos.

## Importación y exportación

Abre **Archivo → Importar Excel o CSV** o **Importar registros** desde el menú de una tabla. Elige un archivo `.xlsx` o CSV UTF-8. En Excel, selecciona una hoja. Para CSV, selecciona coma, punto y coma o tabulador. Puedes indicar si la primera fila contiene encabezados.

Selecciona una sesión y una tabla destino, carga sus columnas y mapea las que quieras importar. Las columnas omitidas quedan a cargo de los valores predeterminados y las restricciones de Oracle. **Validar y previsualizar** revisa los tipos y muestra los errores con el número de fila de Excel o la línea donde comienza el registro CSV. En CSV, `\N` sin comillas representa NULL. Los números en celdas de texto conservan sus ceros iniciales. Para celdas numéricas Excel con un formato como `00000`, se conserva ese relleno al importar a una columna de texto.

**Confirmar importación** usa `executeMany` con binds y autocommit desactivado. Puedes revertir toda la importación si falla una fila o aplicar solo las filas válidas. Un fallo general revierte el lote al SAVEPOINT. Puedes guardar el reporte de errores como CSV. Los controles de COMMIT y ROLLBACK del asistente actúan sobre toda la transacción de la sesión destino. La importación admite archivos de hasta 8 MiB, 128 columnas y 50 000 filas de datos por hoja.

En la grilla, **Exportar** permite guardar las filas filtradas de todas las páginas cargadas o solo las seleccionadas. Los formatos son Excel, CSV, JSON, INSERT y CREATE TABLE. El JSON conserva columnas y filas por separado, incluso cuando existen encabezados repetidos. Los scripts SQL requieren nombres de columna únicos. CREATE TABLE genera una definición a partir de los tipos conocidos y los datos visibles. Para obtener el DDL original con sus opciones y restricciones, usa **Generar DDL** en el catálogo.

Excel se exporta con los campos de texto almacenados como texto. El CSV conserva los ceros en el archivo. Al abrirlo con Excel, selecciona el tipo Texto en las columnas que quieras conservar sin conversión automática.

## Desarrollo PL/SQL

Desde el menú de un objeto en **Objetos**, abre **Editar código PL/SQL** para un procedimiento, función o trigger. La especificación y el cuerpo de un paquete comparten una pestaña. Usa los botones **Especificación** y **Cuerpo** para cambiar de fuente y el desplegable **Procedimientos y funciones** para saltar a una rutina. El editor carga el fuente visible en `ALL_SOURCE` y conserva por separado los borradores de las dos secciones. El código protegido con WRAP se abre en solo lectura. **Guardar** crea una copia `.sql`. **Compilar objeto** aplica en Oracle la sección activa.

Para instalar un paquete desde un `.pck` local, ábrelo desde **Archivo → Abrir archivo** y selecciona la conexión de destino. Usa **Ejecutar script** para compilar las definiciones del archivo en orden y confirma el DDL. Los botones **Especificación** y **Cuerpo** y el desplegable de rutinas navegan por el mismo archivo. Separa las definiciones con `/` en una línea propia.

La compilación requiere autorización explícita para el DDL porque Oracle puede confirmar la transacción pendiente. Antes de enviar el DDL, SQL Studio vuelve a leer el fuente y bloquea la compilación si la revisión cambió. **Recargar fuente** permite volver a la revisión de Oracle. Los errores y avisos de `ALL_ERRORS` se muestran debajo del editor. Selecciona un mensaje con posición para ir a su línea y columna en Monaco.

**Ejecutar procedimiento…** abre las firmas visibles de un procedimiento independiente o público de un paquete. Elige una sobrecarga y proporciona los valores IN e IN OUT. Puedes indicar NULL o usar el valor predeterminado declarado para un parámetro IN. El diálogo muestra los valores OUT e IN OUT y el tiempo de ejecución. Admite parámetros escalares VARCHAR2, CHAR, NUMBER, FLOAT, PLS_INTEGER, BINARY_INTEGER, DATE, TIMESTAMP sin zona horaria y RAW. Introduce números con punto decimal, fechas con `AAAA-MM-DDTHH:MM:SS` y RAW en hexadecimal. Usa un bloque PL/SQL desde el editor SQL para firmas con tipos avanzados. Si las sobrecargas coinciden, indica los parámetros opcionales que las distingan.

La ejecución usa la sesión del objeto con autocommit desactivado. **COMMIT** y **ROLLBACK** actúan sobre la sesión de la pestaña PL/SQL activa cuando hay una.

## Herramientas avanzadas

Las funciones están en **Herramientas**. La lupa de la barra también abre **Búsqueda global**.

- **Explain Plan** muestra el plan estimado de la selección o de la sentencia bajo el cursor mediante `DBMS_XPLAN.DISPLAY`. Admite una sentencia SELECT, WITH o DML. Si hay binds, usa NULL para estimar el plan. La sesión no ejecuta la sentencia objetivo ni confirma cambios pendientes. La aplicación elimina las filas del plan al volver a un SAVEPOINT.
- **DBMS_OUTPUT** se activa antes de ejecutar una consulta, un bloque PL/SQL o un procedimiento desde su diálogo. La captura se lee al terminar y se muestra en el panel de resultados o en el diálogo del procedimiento. La aplicación desactiva la captura en Oracle al terminar cada llamada. Se muestran hasta 200 líneas o 128 KiB por ejecución.
- **Historial SQL** conserva las últimas 500 ejecuciones con el texto SQL, el perfil, la fecha, la duración y el estado. Guarda hasta 64 KiB por consulta y excluye valores bind y resultados. Puedes pausar el registro, buscar, reabrir SQL o borrar el historial.
- **Consultas favoritas** permite guardar, renombrar, modificar, abrir y eliminar hasta 200 consultas. **Agregar pestaña a favoritos** usa el contenido completo de la pestaña SQL. El historial y los favoritos se guardan en el archivo SQLite `queries.sqlite` del perfil local de la aplicación. Los literales del SQL se guardan tal como se escriben. Pausa el historial antes de ejecutar SQL con secretos y evita guardar esas consultas como favoritas.
- **Comparar estructuras** muestra las diferencias de columnas, tipos, nulabilidad, valores predeterminados, restricciones e índices entre tablas de la misma conexión o de conexiones distintas. Identifica elementos por nombre y compara los metadatos visibles. Escribe el esquema y la tabla tal como figuran en el catálogo, normalmente en mayúsculas. La herramienta compara estructura lógica. Las opciones de almacenamiento, particiones y triggers quedan fuera de la comparación.
- **Monitor de sesiones** lista las sesiones de usuario de la instancia seleccionada, con estado, SQL ID, evento y SID bloqueante cuando Oracle los informa. Puedes filtrar solo las activas y actualizar manualmente. Es una vista de solo lectura.
- **Búsqueda global** busca nombres de objetos en los esquemas visibles de la conexión seleccionada o coincidencias por línea en el código PL/SQL de `ALL_SOURCE`. La búsqueda por fuente admite un filtro opcional de esquema. Abre una coincidencia para saltar a la línea en Monaco.

### Privilegios de Oracle

| Herramienta | Acceso requerido |
| --- | --- |
| Explain Plan | Permisos sobre los objetos de la sentencia, una `PLAN_TABLE` accesible con permisos de inserción y lectura, y `EXECUTE` sobre `SYS.DBMS_XPLAN`. En una instalación estándar, Oracle proporciona la tabla de planes a través de un sinónimo. Si falta, consulta con el administrador de la base. |
| DBMS_OUTPUT | `EXECUTE` sobre `SYS.DBMS_OUTPUT`. Oracle suele concederlo a PUBLIC. |
| Monitor | `SELECT` sobre `SYS.V_$SESSION`. Un administrador con permisos puede otorgarlo mediante `GRANT SELECT ON SYS.V_$SESSION TO SQL_STUDIO_USER`, sustituyendo el nombre por la cuenta correspondiente. |
| Búsqueda y comparación | Visibilidad de los objetos y sus metadatos en `ALL_OBJECTS`, `ALL_SOURCE`, `ALL_TAB_COLUMNS`, `ALL_CONSTRAINTS`, `ALL_CONS_COLUMNS`, `ALL_INDEXES`, `ALL_IND_COLUMNS` y `ALL_IND_EXPRESSIONS`, según la operación. |
| Historial y favoritos | Acceso al perfil local de la aplicación. No requieren una conexión Oracle. |

Las consultas de catálogo y monitor usan paginación con `ROWNUM` y evitan sintaxis introducida después de Oracle 11g. La suite de Electron verifica estos flujos con un driver simulado. La validación contra una instancia Oracle 11g en modo Thick queda pendiente.

## Seguridad, resultados y recuperación

- Electron aísla el renderer con sandbox y context isolation. El proceso principal acepta solicitudes IPC de la ventana, el frame principal y la URL esperados. Cada canal valida sus argumentos. El esquema de la aplicación limita los archivos a los recursos del renderer y aplica CSP. Los mensajes públicos de Oracle conservan el código y usan textos controlados para evitar exponer detalles imprevistos.
- El almacén del sistema protege las contraseñas recordadas. En Linux, SQL Studio rechaza el backend `basic_text`. Con un almacén seguro indisponible puedes conectarte introduciendo la contraseña en cada sesión. Los perfiles antiguos conservan sus ajustes y pueden marcarse como **Producción** al editarlos.
- Las vistas previas SQL y de tabla leen cursores en lotes de hasta 25 filas y cierran los cursores y LOB al terminar, cancelar o fallar. **Cancelar ejecución** interrumpe el SQL o la lectura activa y detiene el resto del script. Los cambios pendientes de las sentencias previas siguen sujetos al COMMIT o ROLLBACK de la sesión.
- Una conexión perdida queda marcada como **Sesión perdida**. Usa **Reconectar** para abrir una sesión nueva, con la contraseña guardada si está disponible. El editor deja de usar el destino perdido hasta que elijas otro o se restablezca la conexión. Verifica en Oracle el resultado de la última operación antes de volver a ejecutarla, especialmente si se interrumpió un COMMIT.
- Las conexiones marcadas como **Producción** se identifican en la lista, en el selector y en el editor. Las operaciones de DDL, UPDATE, DELETE y MERGE requieren confirmación. En producción también se confirma el COMMIT y la ejecución de código que pueda escribir, como los bloques PL/SQL, los procedimientos y las sentencias WITH. La grilla y la importación mantienen su confirmación previa.

### Validación automatizada

`npm run test:unit` ejecuta pruebas de lógica aislada. `npm test` abre Electron y comprueba la integración con IPC y los flujos de extremo a extremo usando un driver Oracle de prueba. En Linux sin escritorio puede ejecutarse con `npm test -- --no-sandbox --headless --ozone-platform=headless --disable-gpu`.

Para probar una instancia real, configura `SQL_STUDIO_ORACLE_USER`, `SQL_STUDIO_ORACLE_PASSWORD` y `SQL_STUDIO_ORACLE_CONNECT_STRING` en el entorno local y ejecuta `npm run test:oracle`. Puedes indicar `SQL_STUDIO_ORACLE_CLIENT_DIR` si corresponde a tu plataforma. La comprobación conecta en modo Thick y lee varias páginas de un SELECT de solo lectura. Sin las variables requeridas, el comando informa que la prueba quedó omitida.

La revisión de dependencias actualizó `uuid`, `concurrently` y `piscina` manteniendo Angular 18. La auditoría aún señala un aviso de `glob` en la cadena transitiva de ExcelJS y avisos en Angular 18 y sus herramientas de desarrollo, incluidos dos avisos críticos en las dependencias de compilación `tar` y `websocket-driver`. El informe de npm propone cambios mayores para varias de esas dependencias. Puede reproducirse con `npm audit` y `npm audit --omit=dev`. [Aviso de glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)
