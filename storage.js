import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, 'data');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJson(filename, fallback) {
  ensureDataDir();
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.error(`[storage] Gagal membaca ${filename}:`, err.message);
    return fallback;
  }
}

function writeJson(filename, data) {
  ensureDataDir();
  const filePath = path.join(DATA_DIR, filename);
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

export function loadTasks() {
  return readJson('tasks.json', []);
}

export function saveTasks(tasks) {
  writeJson('tasks.json', tasks);
}

export function loadSubscriptions() {
  return readJson('subscriptions.json', []);
}

export function saveSubscriptions(subscriptions) {
  writeJson('subscriptions.json', subscriptions);
}

export function loadVapidKeys() {
  return readJson('vapid.json', null);
}

export function saveVapidKeys(keys) {
  writeJson('vapid.json', keys);
}
