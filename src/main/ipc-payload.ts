import { ConnectionError } from './errors';

const maxBytes = 32 * 1024 * 1024;
const maxNodes = 1_200_000;

export function validatePayload(args: unknown[]): void {
  let bytes = 0;
  let nodes = 0;
  const active = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++nodes > maxNodes || depth > 12) invalid();
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      if (bytes > maxBytes) invalid();
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) invalid();
    } else if (value && typeof value === 'object') {
      const array = Array.isArray(value);
      if (active.has(value) || (!array && Object.getPrototypeOf(value) !== Object.prototype)) invalid();
      active.add(value);
      if (array) {
        if (value.length > maxNodes - nodes || Object.keys(value).length !== value.length) invalid();
        for (const item of value) visit(item, depth + 1);
      } else {
        for (const [key, item] of Object.entries(value)) {
          if (key === '__proto__' || key === 'prototype' || key === 'constructor') invalid();
          bytes += Buffer.byteLength(key);
          if (bytes > maxBytes) invalid();
          visit(item, depth + 1);
        }
      }
      active.delete(value);
    } else if (value != null && typeof value !== 'boolean') invalid();
  }
  visit(args, 0);
}

function invalid(): never {
  throw new ConnectionError('La solicitud IPC tiene un tipo, tamaño o estructura no admitidos.');
}
