import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import * as webpush from 'web-push';
import {
  loadSubscriptions,
  loadTasks,
  loadVapidKeys,
  saveSubscriptions,
  saveTasks,
  saveVapidKeys,
} from './storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3456;
const CHECK_INTERVAL_MS = 5000;

function ensureVapidKeys() {
  let keys = loadVapidKeys();
  if (!keys || !keys.publicKey || !keys.privateKey) {
    keys = webpush.generateVAPIDKeys();
    saveVapidKeys(keys);
    console.log('[push] VAPID keys baru berhasil dibuat dan disimpan.');
  }
  webpush.setVapidDetails('mailto:pengingat@tugasku.local', keys.publicKey, keys.privateKey);
  return keys;
}

const vapidKeys = ensureVapidKeys();
const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- SSE (Server-Sent Events) untuk sinkronisasi real-time tab yang terbuka ---
const sseClients = new Set();

function broadcastEvent(eventData) {
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({ type: 'connected', now: new Date().toISOString() })}\n\n`);
  sseClients.add(res);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// --- Helper Web Push ---
async function sendPushToAll(payloadObj, targetEndpoint = null) {
  const subscriptions = loadSubscriptions();
  const targets = targetEndpoint
    ? subscriptions.filter((sub) => sub.endpoint === targetEndpoint)
    : subscriptions;

  if (targets.length === 0) {
    return { total: 0, sent: 0, failed: 0, removed: 0, errors: [] };
  }

  const payload = JSON.stringify(payloadObj);
  const expiredEndpoints = new Set();
  const errors = [];
  let sent = 0;
  let failed = 0;

  await Promise.all(
    targets.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, payload, {
          TTL: 86400,
          urgency: 'high',
        });
        sent += 1;
      } catch (err) {
        failed += 1;
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        } else {
          errors.push({
            statusCode: statusCode || null,
            message: err?.message || 'Push error',
          });
          console.error('[push] Gagal kirim notifikasi:', statusCode, err?.message);
        }
      }
    }),
  );

  if (expiredEndpoints.size > 0) {
    const remaining = subscriptions.filter((sub) => !expiredEndpoints.has(sub.endpoint));
    saveSubscriptions(remaining);
  }

  return {
    total: targets.length,
    sent,
    failed,
    removed: expiredEndpoints.size,
    errors,
  };
}

// --- Helper Tugas ---
function sanitizeIsoDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function advanceDateByRepeat(isoDate, repeat) {
  if (!isoDate) return null;
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return null;
  const now = Date.now();
  const stepDays = repeat === 'daily' ? 1 : repeat === 'weekly' ? 7 : 0;
  if (stepDays === 0) return isoDate;

  do {
    date.setDate(date.getDate() + stepDays);
  } while (date.getTime() <= now);

  return date.toISOString();
}

function formatDeadlineText(task) {
  const parts = [];
  if (task.description) {
    parts.push(task.description);
  }
  if (task.dueAt) {
    const due = new Date(task.dueAt);
    const formatted = due.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    parts.push(`Deadline: ${formatted}`);
  }
  if (parts.length === 0) {
    parts.push('Waktunya mengerjakan tugas ini!');
  }
  return parts.join(' • ');
}

// --- Routes: Push ---
app.get('/api/push/vapid-public-key', (_req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.get('/api/push/status', (_req, res) => {
  const subscriptions = loadSubscriptions();
  res.json({ subscriptionCount: subscriptions.length });
});

app.post('/api/push/subscribe', (req, res) => {
  const subscription = req.body;
  if (!subscription || !subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
    return res.status(400).json({ error: 'Data push subscription tidak valid.' });
  }

  const subscriptions = loadSubscriptions();
  const existingIdx = subscriptions.findIndex((s) => s.endpoint === subscription.endpoint);
  const record = {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime ?? null,
    keys: {
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
    },
    updatedAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    subscriptions[existingIdx] = record;
  } else {
    subscriptions.push(record);
  }

  saveSubscriptions(subscriptions);
  return res.json({ ok: true, subscriptionCount: subscriptions.length });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const { endpoint } = req.body || {};
  if (!endpoint) {
    return res.status(400).json({ error: 'Endpoint wajib disertakan.' });
  }
  const subscriptions = loadSubscriptions();
  const filtered = subscriptions.filter((s) => s.endpoint !== endpoint);
  saveSubscriptions(filtered);
  return res.json({ ok: true, subscriptionCount: filtered.length });
});

app.post('/api/push/test', async (req, res) => {
  const targetEndpoint = req.body?.endpoint || null;
  const result = await sendPushToAll(
    {
      title: '🔔 Tes Notifikasi TugasKu',
      body: 'Notifikasi latar belakang aktif! Pengingat tugas akan muncul meski website ditutup.',
      tag: 'test-notification',
      url: '/',
      isTest: true,
    },
    targetEndpoint,
  );

  if (result.total === 0) {
    return res.status(400).json({
      error: 'Belum ada perangkat yang berlangganan notifikasi. Aktifkan notifikasi terlebih dahulu.',
    });
  }
  return res.json({ ok: result.sent > 0, ...result });
});

// --- Routes: Tasks ---
app.get('/api/tasks', (_req, res) => {
  res.json({ tasks: loadTasks() });
});

app.post('/api/tasks', (req, res) => {
  const body = req.body || {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title) {
    return res.status(400).json({ error: 'Judul tugas tidak boleh kosong.' });
  }

  const now = new Date().toISOString();
  const validCategories = new Set(['kuliah', 'kerja', 'pribadi', 'lainnya']);
  const validPriorities = new Set(['low', 'medium', 'high']);
  const validRepeats = new Set(['none', 'daily', 'weekly']);

  const dueAt = sanitizeIsoDate(body.dueAt);
  const remindAt = sanitizeIsoDate(body.remindAt);

  const task = {
    id: crypto.randomUUID(),
    title: title.slice(0, 140),
    description: typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '',
    category: validCategories.has(body.category) ? body.category : 'pribadi',
    priority: validPriorities.has(body.priority) ? body.priority : 'medium',
    dueAt,
    remindAt,
    repeat: validRepeats.has(body.repeat) ? body.repeat : 'none',
    completed: false,
    completedAt: null,
    notifiedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const tasks = loadTasks();
  tasks.unshift(task);
  saveTasks(tasks);
  broadcastEvent({ type: 'tasks-updated', reason: 'created', taskId: task.id });
  return res.status(201).json({ task });
});

app.patch('/api/tasks/:id', (req, res) => {
  const { id } = req.params;
  const body = req.body || {};
  const tasks = loadTasks();
  const index = tasks.findIndex((t) => t.id === id);
  if (index === -1) {
    return res.status(404).json({ error: 'Tugas tidak ditemukan.' });
  }

  const current = tasks[index];
  const validCategories = new Set(['kuliah', 'kerja', 'pribadi', 'lainnya']);
  const validPriorities = new Set(['low', 'medium', 'high']);
  const validRepeats = new Set(['none', 'daily', 'weekly']);

  const nextRemindAt =
    body.remindAt !== undefined ? sanitizeIsoDate(body.remindAt) : current.remindAt;
  const remindAtChanged = nextRemindAt !== current.remindAt;

  const updated = {
    ...current,
    title:
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 140)
        : current.title,
    description:
      typeof body.description === 'string'
        ? body.description.trim().slice(0, 500)
        : current.description,
    category: validCategories.has(body.category) ? body.category : current.category,
    priority: validPriorities.has(body.priority) ? body.priority : current.priority,
    dueAt: body.dueAt !== undefined ? sanitizeIsoDate(body.dueAt) : current.dueAt,
    remindAt: nextRemindAt,
    repeat: validRepeats.has(body.repeat) ? body.repeat : current.repeat,
    notifiedAt: remindAtChanged ? null : current.notifiedAt,
    updatedAt: new Date().toISOString(),
  };

  if (typeof body.completed === 'boolean') {
    updated.completed = body.completed;
    updated.completedAt = body.completed ? new Date().toISOString() : null;
  }

  tasks[index] = updated;
  saveTasks(tasks);
  broadcastEvent({ type: 'tasks-updated', reason: 'updated', taskId: id });
  return res.json({ task: updated });
});

app.post('/api/tasks/:id/complete', (req, res) => {
  const { id } = req.params;
  const tasks = loadTasks();
  const index = tasks.findIndex((t) => t.id === id);
  if (index === -1) {
    return res.status(404).json({ error: 'Tugas tidak ditemukan.' });
  }

  const current = tasks[index];
  const now = new Date().toISOString();

  if (current.repeat && current.repeat !== 'none') {
    const nextDue = advanceDateByRepeat(current.dueAt, current.repeat);
    const nextRemind = advanceDateByRepeat(current.remindAt, current.repeat);
    tasks[index] = {
      ...current,
      dueAt: nextDue,
      remindAt: nextRemind,
      completed: false,
      completedAt: null,
      notifiedAt: null,
      updatedAt: now,
    };
  } else {
    tasks[index] = {
      ...current,
      completed: true,
      completedAt: now,
      updatedAt: now,
    };
  }

  saveTasks(tasks);
  broadcastEvent({ type: 'tasks-updated', reason: 'completed', taskId: id });
  return res.json({ task: tasks[index], rescheduled: current.repeat !== 'none' });
});

app.post('/api/tasks/:id/toggle', (req, res) => {
  const { id } = req.params;
  const tasks = loadTasks();
  const index = tasks.findIndex((t) => t.id === id);
  if (index === -1) {
    return res.status(404).json({ error: 'Tugas tidak ditemukan.' });
  }

  const current = tasks[index];
  const now = new Date().toISOString();

  if (!current.completed && current.repeat && current.repeat !== 'none') {
    tasks[index] = {
      ...current,
      dueAt: advanceDateByRepeat(current.dueAt, current.repeat),
      remindAt: advanceDateByRepeat(current.remindAt, current.repeat),
      completed: false,
      completedAt: null,
      notifiedAt: null,
      updatedAt: now,
    };
    saveTasks(tasks);
    broadcastEvent({ type: 'tasks-updated', reason: 'rescheduled', taskId: id });
    return res.json({ task: tasks[index], rescheduled: true });
  }

  const nextCompleted = !current.completed;
  tasks[index] = {
    ...current,
    completed: nextCompleted,
    completedAt: nextCompleted ? now : null,
    updatedAt: now,
  };

  saveTasks(tasks);
  broadcastEvent({ type: 'tasks-updated', reason: 'toggled', taskId: id });
  return res.json({ task: tasks[index], rescheduled: false });
});

app.post('/api/tasks/:id/snooze', (req, res) => {
  const { id } = req.params;
  const minutesRaw = Number(req.body?.minutes);
  const minutes = Number.isFinite(minutesRaw) && minutesRaw > 0 ? Math.min(minutesRaw, 10080) : 10;

  const tasks = loadTasks();
  const index = tasks.findIndex((t) => t.id === id);
  if (index === -1) {
    return res.status(404).json({ error: 'Tugas tidak ditemukan.' });
  }

  const now = Date.now();
  const nextRemindAt = new Date(now + minutes * 60 * 1000).toISOString();
  tasks[index] = {
    ...tasks[index],
    completed: false,
    completedAt: null,
    remindAt: nextRemindAt,
    notifiedAt: null,
    updatedAt: new Date(now).toISOString(),
  };

  saveTasks(tasks);
  broadcastEvent({ type: 'tasks-updated', reason: 'snoozed', taskId: id });
  return res.json({ task: tasks[index] });
});

app.delete('/api/tasks/:id', (req, res) => {
  const { id } = req.params;
  const tasks = loadTasks();
  const filtered = tasks.filter((t) => t.id !== id);
  if (filtered.length === tasks.length) {
    return res.status(404).json({ error: 'Tugas tidak ditemukan.' });
  }
  saveTasks(filtered);
  broadcastEvent({ type: 'tasks-updated', reason: 'deleted', taskId: id });
  return res.json({ ok: true });
});

// --- Background Reminder Scheduler ---
let isCheckingReminders = false;

async function checkDueReminders() {
  if (isCheckingReminders) return;
  isCheckingReminders = true;

  try {
    const tasks = loadTasks();
    const nowMs = Date.now();
    const dueTasks = tasks.filter(
      (task) =>
        !task.completed &&
        task.remindAt &&
        !task.notifiedAt &&
        new Date(task.remindAt).getTime() <= nowMs,
    );

    if (dueTasks.length === 0) return;

    let changed = false;
    for (const task of dueTasks) {
      const priorityPrefix =
        task.priority === 'high' ? '🔴 [PENTING] ' : task.priority === 'medium' ? '⏰ ' : '📌 ';

      const result = await sendPushToAll({
        title: `${priorityPrefix}${task.title}`,
        body: formatDeadlineText(task),
        taskId: task.id,
        priority: task.priority,
        tag: `task-${task.id}`,
        url: `/?task=${encodeURIComponent(task.id)}`,
      });

      const idx = tasks.findIndex((t) => t.id === task.id);
      if (idx !== -1) {
        const nowIso = new Date().toISOString();
        tasks[idx] = {
          ...tasks[idx],
          notifiedAt: nowIso,
          updatedAt: nowIso,
        };
        changed = true;
      }

      console.log(
        `[scheduler] Mengirim pengingat "${task.title}" -> terkirim: ${result.sent}/${result.total}`,
      );
    }

    if (changed) {
      saveTasks(tasks);
      broadcastEvent({ type: 'tasks-updated', reason: 'reminder-sent' });
    }
  } catch (err) {
    console.error('[scheduler] Error saat mengecek pengingat:', err);
  } finally {
    isCheckingReminders = false;
  }
}

app.listen(PORT, () => {
  console.log(`Server Pengingat Tugas (TugasKu) berjalan di http://localhost:${PORT}`);
  checkDueReminders();
  setInterval(checkDueReminders, CHECK_INTERVAL_MS);
});
