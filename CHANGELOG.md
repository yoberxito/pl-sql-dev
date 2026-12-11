# Notas de versión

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
