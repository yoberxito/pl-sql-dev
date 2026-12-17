import { oracleSqlTokens } from './oracle-sql';

export interface PackageRoutineTarget { kind: 'PROCEDURE' | 'FUNCTION'; name: string; occurrence: number }
export interface PackageRoutine extends PackageRoutineTarget { offset: number }
const identifier = /^(?:"(?:""|[^"])+"|[A-Za-z][\w$#]*)$/;

export function packageRoutines(text: string): PackageRoutine[] {
  const routines: PackageRoutine[] = [];
  const occurrences = new Map<string, number>();
  let declaration: Pick<PackageRoutine, 'kind' | 'offset'> | undefined;
  for (const match of text.matchAll(oracleSqlTokens)) {
    const token = match[0];
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (declaration && identifier.test(token)) {
      const key = routineKey({ ...declaration, name: token });
      const occurrence = occurrences.get(key) ?? 0;
      routines.push({ ...declaration, name: token, occurrence });
      occurrences.set(key, occurrence + 1);
    }
    const kind = token.toUpperCase();
    declaration = kind === 'PROCEDURE' || kind === 'FUNCTION' ? { kind, offset: match.index } : undefined;
  }
  return routines;
}

export function findPackageRoutine(text: string, target: PackageRoutineTarget): PackageRoutine | undefined {
  const key = routineKey(target);
  return packageRoutines(text).find(routine => routine.occurrence === target.occurrence && routineKey(routine) === key);
}

function routineKey(routine: Pick<PackageRoutineTarget, 'kind' | 'name'>): string {
  const name = routine.name.startsWith('"') ? routine.name.slice(1, -1).replaceAll('""', '"') : routine.name.toUpperCase();
  return JSON.stringify([routine.kind, name]);
}
