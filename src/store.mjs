// Tiny JSON file store. Data stays on the machine running the app; never committed.
import fs from 'node:fs';
import path from 'node:path';

export function storeFile(env = process.env) {
  const dir = env.DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dir, 'store.json');
}

const EMPTY = () => ({ sellers: {}, states: {}, orders: {}, outbox: [] });

export function load(env = process.env) {
  const file = storeFile(env);
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...EMPTY(), ...data };
  } catch {
    return EMPTY();
  }
}

export function save(store, env = process.env) {
  const file = storeFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 });
}
