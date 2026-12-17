# Notas de versión

## SQL Studio 0.2.9

- **Archivo → Nuevo** abre plantillas editables para programas PL/SQL, fuentes Java, prueba PL/SQL, scripts y objetos Oracle. También da acceso al plan de ejecución de la consulta activa.
- Añade archivos recientes, guardado y cierre de varias pestañas y planes de trabajo portátiles `.sqlwork`.
- El explorador incluye vistas materializadas, tipos, fuentes Java, directorios, librerías y objetos del Scheduler. El menú de una tabla muestra el diagrama de sus claves foráneas visibles.
- En un `.pck`, **▶ Compilar paquete** procesa las definiciones en el orden del archivo. Si Oracle informa un error de compilación, detiene el script. El registro de Mensajes permite ir a la ubicación original del error.

## SQL Studio 0.2.8

- Muestra la preparación del SQL, el progreso por etapas de compilación y el registro en vivo de las sentencias.
- Incluye en **Mensajes** los diagnósticos de Oracle al compilar paquetes mediante un script, con la rutina más cercana a cada línea de error.

## SQL Studio 0.2.7

- Muestra la actividad y el tiempo de ejecución en la barra de estado, con avance por sentencia en los scripts SQL.

## SQL Studio 0.2.6

- Despliega la especificación, el cuerpo y las rutinas de los paquetes desde el explorador lateral.
- Muestra los parámetros y el retorno de las funciones independientes, con acceso directo al código fuente.

## SQL Studio 0.2.5

- Abre, guarda y ejecuta paquetes PL/SQL desde archivos `.pck` locales.
- Navega entre la especificación, el cuerpo y las rutinas de un paquete desde una sola pestaña del editor.

## SQL Studio 0.2.4

- **Filas por página → Todas** carga más filas de un `SELECT` ejecutado por separado al llegar al final y muestra la cantidad recuperada.
- Un resultado editable `FOR UPDATE` puede ampliarse tras confirmar la ejecución sin el límite de vista previa.

## SQL Studio 0.2.3

- Añade **Filas por página → Todas** para recorrer los resultados cargados con desplazamiento continuo.

## SQL Studio 0.2.2

- Pega un bloque de Excel sobre filas existentes e inserta las filas sobrantes en el mismo lote de hasta 200 registros.
- Permite revisar, aplicar y confirmar los cambios de la grilla desde el botón COMMIT.
- Convierte fechas `DD/MM/AAAA` del portapapeles al formato de la grilla al pegarlas en columnas DATE.

## SQL Studio 0.2.1

- Corrige la lectura de `VIRTUAL_COLUMN` del diccionario Oracle. Las columnas físicas de tipos compatibles se pueden editar y recibir datos pegados desde Excel, también en resultados `FOR UPDATE` identificados por `ROWID`. Las columnas virtuales conservan su protección.
- Corrige la selección de columnas de destino para importar archivos Excel y CSV.

## SQL Studio 0.2.0

- Instalador asistido NSIS para Windows x64, con icono de la aplicación, accesos directos, desinstalador y conservación de los datos del usuario.
- Asistente de Oracle Instant Client con selección de carpeta, diagnóstico local de carga Thick y configuración por perfil. Instant Client se descarga por separado.
- Editor SQL y PL/SQL con pestañas Monaco, ejecución transaccional y cancelación, explorador Oracle, compilación con diagnósticos y ejecución de procedimientos.
- Edición de datos identificables, importación y exportación, Explain Plan, DBMS_OUTPUT, historial, favoritos, comparación de tablas y monitor de sesiones sujeto a permisos.
- Marcado de producción, confirmación de operaciones sensibles y recuperación explícita de conexiones perdidas.

## Validación

Las pruebas de integración y extremo a extremo usan un driver Oracle simulado. Los resultados comprobados para esta distribución figuran en la hoja de ruta. La conexión Thick contra Oracle real se comprueba por separado.
