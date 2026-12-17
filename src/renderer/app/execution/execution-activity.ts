import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { ExecutionProgress } from '../../../shared/execution';

export type ExecutionOutcome = 'ok' | 'cancelled' | 'error';

interface Activity {
  label: string;
  started: number;
  elapsed?: number;
  outcome?: ExecutionOutcome;
  progress?: ExecutionProgress;
  stage?: { label: string; completed?: number; total?: number };
  cancelling?: boolean;
}

@Injectable({ providedIn: 'root' })
export class ExecutionActivity {
  private readonly active = signal(new Map<symbol, Activity>());
  private readonly last = signal<Activity | undefined>(undefined);
  private readonly now = signal(0);
  private timer?: ReturnType<typeof setInterval>;
  readonly current = computed(() => [...this.active().values()].at(-1) ?? this.last());
  readonly meter = computed(() => {
    const activity = this.current();
    const progress = activity?.stage?.total ? activity.stage : activity?.progress;
    if (progress?.total === undefined || progress.total <= 1 || progress.completed === undefined) return undefined;
    return { value: progress.completed, max: progress.total, percent: Math.round(100 * progress.completed / progress.total) };
  });
  readonly duration = computed(() => {
    const activity = this.current();
    if (!activity) return '';
    const elapsed = activity.elapsed ?? Math.max(0, this.now() - activity.started);
    if (activity.outcome && elapsed < 1000) return `${Math.round(elapsed)} ms`;
    const seconds = Math.floor(elapsed / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
  }

  start(label: string) {
    const key = Symbol();
    const started = performance.now();
    this.now.set(started);
    this.active.update(active => new Map(active).set(key, { label, started }));
    this.timer ??= setInterval(() => this.now.set(performance.now()), 250);
    const update = (patch: Partial<Activity>) => {
      const activity = this.active().get(key);
      if (activity) this.active.update(active => new Map(active).set(key, { ...activity, ...patch }));
    };
    return {
      progress: (progress: ExecutionProgress) => update({ progress }),
      stage: (label: string, completed?: number, total?: number) => update({ stage: { label, completed, total } }),
      cancelling: (cancelling: boolean) => update({ cancelling }),
      finish: (outcome: ExecutionOutcome) => {
        const remaining = new Map(this.active());
        const activity = remaining.get(key);
        if (!activity) return;
        remaining.delete(key);
        this.last.set({ ...activity, outcome, elapsed: performance.now() - started });
        this.active.set(remaining);
        if (!remaining.size) {
          clearInterval(this.timer);
          this.timer = undefined;
        }
      },
    };
  }
}
