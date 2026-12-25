import type {
  AttendanceAnomalyFlag,
  AttendanceEventType,
  ShiftComplianceStatus,
  WeatherSnapshot,
} from './types';

export interface QueuedAttendanceItem {
  queueId: string;
  idempotencyKey: string;
  authUid: string;
  actorId: string;
  subjectId: string;
  subjectNameEn: string;
  subjectNameAr: string;
  eventType: AttendanceEventType;
  missionId: string | null;
  lat: number;
  lng: number;
  accuracyM: number;
  addressLabelAr: string;
  addressLabelEn: string;
  weather: WeatherSnapshot;
  isMockLocation: boolean;
  photoProofName: string | null;
  photoProof?: {
    fileName: string;
    mimeType: 'image/jpeg' | 'image/webp';
    dataUrl: string;
    byteSize: number;
  } | null;
  capturedAtClient: string;
  notes: string;
  shiftDurationMinutes?: number;
  shiftId?: string | null;
  shiftCode?: string | null;
  shiftStatus?: ShiftComplianceStatus;
  lateMinutes?: number | null;
  earlyLeaveMinutes?: number | null;
  overtimeMinutes?: number | null;
  anomalyFlags?: AttendanceAnomalyFlag[];
  queuedAt: string;
  attempts: number;
  lastError?: string | null;
}

const DB_NAME = 'fieldmission_offline_outbox_v1';
const DB_VERSION = 1;
const STORE_NAME = 'attendance_queue';
const FALLBACK_KEY = 'fm_offline_attendance_queue_v1';

const listeners = new Set<(count: number) => void>();

function notifyListeners(count: number) {
  for (const fn of listeners) {
    try {
      fn(count);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeOfflineQueueCount(cb: (count: number) => void): () => void {
  listeners.add(cb);
  void getOfflineQueueCount().then(cb).catch(() => cb(0));
  return () => {
    listeners.delete(cb);
  };
}

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'queueId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open outbox DB'));
  });
}

function readFallback(): QueuedAttendanceItem[] {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedAttendanceItem[]) : [];
  } catch {
    return [];
  }
}

function writeFallback(items: QueuedAttendanceItem[]): void {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(items));
  } catch {
    // Storage full or disabled
  }
}

export async function listQueuedAttendance(): Promise<QueuedAttendanceItem[]> {
  try {
    const db = await openOutboxDb();
    return await new Promise<QueuedAttendanceItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as QueuedAttendanceItem[]) ?? [];
        rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
        resolve(rows);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read queue'));
    });
  } catch {
    return readFallback().sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  }
}

export async function getOfflineQueueCount(): Promise<number> {
  const items = await listQueuedAttendance();
  return items.length;
}

export async function enqueueAttendanceItem(
  item: QueuedAttendanceItem
): Promise<QueuedAttendanceItem> {
  const existing = await listQueuedAttendance();
  if (existing.some((x) => x.idempotencyKey === item.idempotencyKey)) {
    notifyListeners(existing.length);
    return item;
  }

  try {
    const db = await openOutboxDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to enqueue item'));
    });
  } catch {
    writeFallback([...existing, item]);
  }
  notifyListeners(existing.length + 1);
  return item;
}

export async function removeQueuedAttendanceItem(queueId: string): Promise<void> {
  try {
    const db = await openOutboxDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(queueId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to remove queued item'));
    });
  } catch {
    writeFallback(readFallback().filter((x) => x.queueId !== queueId));
  }
  notifyListeners(await getOfflineQueueCount());
}

export async function updateQueuedAttendanceItem(item: QueuedAttendanceItem): Promise<void> {
  try {
    const db = await openOutboxDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to update queued item'));
    });
  } catch {
    const list = readFallback().map((x) => (x.queueId === item.queueId ? item : x));
    writeFallback(list);
  }
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('failed to fetch') ||
    msg.includes('unavailable') ||
    msg.includes('timeout')
  );
}
