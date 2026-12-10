import { Component, input } from '@angular/core';
import type { DbmsOutput } from '../../../shared/tools';

@Component({
  selector: 'sql-studio-dbms-output',
  standalone: true,
  template: `
    @if (buffer(); as output) {
      @if (output.message) { <p role="status">{{ output.message }}</p> }
      @if (output.lines.length) { <pre>{{ output.lines.join('\\n') }}</pre> }
      @if (output.truncated) { <p>Salida parcial. Se alcanzó el límite de captura.</p> }
      @if (!output.lines.length && !output.message) { <p>Sin líneas de DBMS_OUTPUT.</p> }
    }
  `,
  styles: [`pre { margin: 0; padding: 6px 8px; color: var(--text); background: var(--editor); font: 12px ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
            p { padding-inline: 8px; color: var(--muted); }`],
})
export class DbmsOutputComponent {
  readonly buffer = input.required<DbmsOutput>();
}
