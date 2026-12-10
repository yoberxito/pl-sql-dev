# Instalación de SQL Studio en Windows

## Requisitos

- Windows 10 u 11 de 64 bits sobre arquitectura x64.
- Acceso de red al servidor Oracle y una cuenta concedida por tu administrador.
- Oracle Instant Client Basic para Windows x64, en una versión compatible con la versión y el parche del servidor. Para Oracle Database **11.2.0.4**, consulta la interoperabilidad con Instant Client **19c**. Comprueba por separado los parches anteriores de 11g y las versiones posteriores.
- El redistribuible Microsoft Visual C++ x64 que requiere la versión concreta de Instant Client.

Descarga el cliente desde Oracle y revisa los términos aplicables antes de instalarlo. El instalador de SQL Studio contiene el driver Node.js y su complemento nativo. Oracle Instant Client y los redistribuibles de Microsoft se obtienen e instalan por separado. [Oracle Instant Client para Windows x64](https://www.oracle.com/database/technologies/instant-client/winx64-64-downloads.html)

## Instalar o actualizar

1. Descarga `SQL-Studio-Setup-0.2.0-x64.exe` y compara su SHA-256 con el valor de la distribución. En PowerShell puedes usar `Get-FileHash .\SQL-Studio-Setup-0.2.0-x64.exe -Algorithm SHA256`.
2. Cierra SQL Studio si lo tienes abierto. Ejecuta el instalador y elige la instalación para tu usuario y la carpeta de destino. Solo el modo para todos los usuarios requiere iniciar el instalador con permisos de administrador.
3. Inicia **SQL Studio** desde el menú Inicio o el acceso directo del escritorio. La versión aparece en la barra de estado.

La actualización conserva las preferencias y los datos del usuario. Para hacer una copia de seguridad, cierra SQL Studio y copia `%APPDATA%\sql-studio`. La copia incluye perfiles, historial, favoritos y borradores. Las credenciales recordadas están cifradas con el almacén de Windows y pueden requerir que vuelvas a introducirlas si cambias de cuenta o equipo.

## Configurar Oracle

1. Descomprime el paquete oficial en una carpeta local. Instala el redistribuible de Visual C++ indicado por Oracle para ese paquete.
2. En **Explorador → Conexiones**, abre un perfil nuevo o edita uno desconectado. Desde **Configurar cliente…**, selecciona la carpeta que contiene `oci.dll` o usa el cliente reconocido por el sistema.
3. Pulsa **Comprobar cliente**. El asistente comprueba la arquitectura del DLL cuando se eligió una carpeta en Windows y muestra la versión si el cliente carga en modo Thick.
4. Pulsa **Usar en este perfil**. Elige **Alias TNS** y abre el desplegable **Base de datos** si ya tienes un `tnsnames.ora`, o completa el host y el puerto con **SID** o **Service Name**. Introduce tu usuario. Pulsa **Probar conexión** para verificar autenticación y permisos, y guarda el perfil para recordar la carpeta elegida.

Windows puede informar **DPI-1047** si la carpeta, su arquitectura o alguna DLL dependiente es incorrecta. Comprueba el paquete, `oci.dll` y el redistribuible. Reinicia SQL Studio antes de usar una instalación de Oracle Client diferente de la que ya cargó una conexión.

## Desinstalar

Abre **Configuración → Aplicaciones → Aplicaciones instaladas**, busca **SQL Studio** y elige **Desinstalar**. También está disponible el desinstalador de la carpeta de instalación. La desinstalación estándar conserva `%APPDATA%\sql-studio` para una futura reinstalación. Si deseas borrar los datos personales, haz una copia y elimina esa carpeta después de cerrar la aplicación.

## Compilar la distribución

En Windows x64, instala Node.js 22.12 o superior de la rama 22 y ejecuta `npm ci` y `npm run package:win`. El instalador aparece en `release/`. Para una distribución firmada, configura el certificado aprobado con `WIN_CSC_LINK` y `WIN_CSC_KEY_PASSWORD` antes de compilar. Verifica con `Get-AuthenticodeSignature` que el certificado del instalador corresponda al editor esperado.
