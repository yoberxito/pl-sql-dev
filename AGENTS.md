# SQL Studio

- Trabaja desde la raíz del checkout existente. Usa Node.js 22.12 o superior dentro de la rama 22 y ejecuta `npm ci` para respetar el archivo de bloqueo.
- Mantén separados `src/main`, `src/preload`, `src/renderer` y los contratos de `src/shared`. Los contratos compartidos deben ser independientes de Electron, Angular y Node.js.
- El proceso principal controla Oracle, SQLite, archivos y credenciales. Mantén el preload aislado y mínimo. Expón una función de dominio por operación IPC y comprueba el frame, el origen y los argumentos en el proceso principal.
- Conserva `sandbox` y `contextIsolation` habilitados y `nodeIntegration` deshabilitado. Mantén las ventanas limitadas a los recursos de la aplicación.
- No agregues credenciales, archivos de configuración privados de Oracle ni logs con datos sensibles al repositorio. Mantén las sesiones y las credenciales fuera de Angular.
- Usa componentes standalone de Angular y consulta [ROADMAP.md](ROADMAP.md) antes de incorporar funcionalidad de una fase posterior.
- Ejecuta `npm test` al cambiar el arranque, IPC o el renderer. La prueba necesita una sesión gráfica en Linux. Verifica el instalador y Oracle Thick en Windows x64 cuando el cambio afecte esas integraciones.
