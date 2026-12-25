import { auth } from './firebase';
import { recordAttendanceEvent } from './firestoreRepo';
import {
  listQueuedAttendance,
  removeQueuedAttendanceItem,
  updateQueuedAttendanceItem,
} from './offlineQueue';
import type {
  AttendanceAnomalyFlag,
  AttendanceEvent,
  AttendanceVerificationSource,
  UserRecord,
  WeatherSnapshot,
} from './types';

export interface SyncOutboxSummary {
  synced: number;
  failed: number;
  remaining: number;
}

/**
 * Flushes all queued offline attendance records from IndexedDB to Firestore,
 * verifying each timestamp & weather snapshot via /v1/attendance/verify when reachable.
 * Safe to invoke repeatedly — deduplicates against existing records by idempotencyKey.
 */
export async function flushOfflineAttendanceQueue(params: {
  authUid: string;
  actor: UserRecord;
  users: UserRecord[];
  existingAttendance: AttendanceEvent[];
}): Promise<SyncOutboxSummary> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const queued = await listQueuedAttendance();
    return { synced: 0, failed: 0, remaining: queued.length };
  }

  const queue = await listQueuedAttendance();
  if (queue.length === 0) {
    return { synced: 0, failed: 0, remaining: 0 };
  }

  const knownKeys = new Set(params.existingAttendance.map((a) => a.idempotencyKey));
  const userMap = new Map(params.users.map((u) => [u.id, u]));
  const idToken = await auth.currentUser?.getIdToken().catch(() => null);

  let synced = 0;
  let failed = 0;

  for (const item of queue) {
    // Only flush items authored by the active user session
    if (item.authUid !== params.authUid) continue;

    if (knownKeys.has(item.idempotencyKey)) {
      await removeQueuedAttendanceItem(item.queueId);
      synced += 1;
      continue;
    }

    const subject = userMap.get(item.subjectId) ?? params.actor;

    let serverRecordedAt = item.capturedAtClient;
    let verificationSource: AttendanceVerificationSource = 'CLIENT_FALLBACK';
    let clockSkewSec: number | null = null;
    let weather: WeatherSnapshot = item.weather;
    let anomalyFlags: AttendanceAnomalyFlag[] = [...(item.anomalyFlags ?? [])];

    if (idToken) {
      try {
        const res = await fetch('/v1/attendance/verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            lat: item.lat,
            lng: item.lng,
            accuracyM: item.accuracyM,
            capturedAtClient: item.capturedAtClient,
            isMockLocation: item.isMockLocation,
          }),
        });
        if (res.ok) {
          const verified = (await res.json()) as {
            serverRecordedAt: string;
            verificationSource: AttendanceVerificationSource;
            clockSkewSec: number | null;
            anomalyFlags: AttendanceAnomalyFlag[];
            weather: WeatherSnapshot;
          };
          serverRecordedAt = verified.serverRecordedAt;
          verificationSource = verified.verificationSource;
          clockSkewSec = verified.clockSkewSec;
          weather = verified.weather;
          anomalyFlags = Array.from(
            new Set([...anomalyFlags, ...verified.anomalyFlags])
          ).slice(0, 8) as AttendanceAnomalyFlag[];
        }
      } catch {
        // Keep offline snapshot when verification proxy is temporarily unreachable
      }
    }

    try {
      await recordAttendanceEvent(params.authUid, params.actor, subject, {
        eventType: item.eventType,
        missionId: item.missionId,
        lat: item.lat,
        lng: item.lng,
        accuracyM: item.accuracyM,
        addressLabelAr: item.addressLabelAr,
        addressLabelEn: item.addressLabelEn,
        weather,
        isMockLocation: item.isMockLocation,
        photoProofName: item.photoProofName,
        photoProof: item.photoProof ?? null,
        capturedAtClient: item.capturedAtClient,
        recordedAtServer: serverRecordedAt,
        verificationSource,
        clockSkewSec,
        anomalyFlags,
        syncState: 'OFFLINE_QUEUED',
        shiftId: item.shiftId ?? null,
        shiftCode: item.shiftCode ?? null,
        shiftStatus: item.shiftStatus,
        lateMinutes: item.lateMinutes ?? null,
        earlyLeaveMinutes: item.earlyLeaveMinutes ?? null,
        overtimeMinutes: item.overtimeMinutes ?? null,
        idempotencyKey: item.idempotencyKey,
        notes: item.notes,
        shiftDurationMinutes: item.shiftDurationMinutes,
      });
      await removeQueuedAttendanceItem(item.queueId);
      knownKeys.add(item.idempotencyKey);
      synced += 1;
    } catch (err) {
      failed += 1;
      await updateQueuedAttendanceItem({
        ...item,
        attempts: item.attempts + 1,
        lastError: err instanceof Error ? err.message : 'Sync failed',
      });
    }
  }

  const remaining = (await listQueuedAttendance()).length;
  return { synced, failed, remaining };
}
