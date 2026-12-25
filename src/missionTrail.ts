import type {
  AttendanceEvent,
  MissionRecord,
  MissionTrailPoint,
} from './types';

export interface PlaybackPoint extends MissionTrailPoint {
  tsMs: number;
  cumulativeDistanceM: number;
}

export interface InterpolatedPlaybackState {
  lat: number;
  lng: number;
  tsMs: number;
  recordedAt: string;
  speedMps: number;
  bearingDeg: number;
  batteryPct: number | null;
  accuracyM: number | null;
  distanceTraveledM: number;
  isMockLocation: boolean;
  progress: number;
  activeSegmentIndex: number;
  nearestCheckpoint: PlaybackPoint;
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dLambda = ((lng2 - lng1) * Math.PI) / 180;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/**
 * Merges real stored GPS trail points with attendance check-in/out records
 * linked to the mission, deduplicates close duplicates, sorts chronologically,
 * and computes cumulative distance & derived bearing/speed when absent.
 */
export function buildPlaybackTimeline(
  mission: MissionRecord,
  storedPoints: MissionTrailPoint[],
  attendance: AttendanceEvent[]
): PlaybackPoint[] {
  const attendancePoints: MissionTrailPoint[] = attendance
    .filter((a) => a.missionId === mission.id)
    .map((a) => ({
      lat: a.lat,
      lng: a.lng,
      recordedAt: a.recordedAtServer,
      source: a.eventType,
      accuracyM: a.accuracyM,
      isMockLocation: a.isMockLocation,
      labelAr:
        a.eventType === 'CHECK_IN'
          ? `تسجيل حضور · ${a.addressLabelAr}`
          : `تسجيل انصراف · ${a.addressLabelAr}`,
      labelEn:
        a.eventType === 'CHECK_IN'
          ? `Check-In · ${a.addressLabelEn}`
          : `Check-Out · ${a.addressLabelEn}`,
    }));

  const combined = [...storedPoints, ...attendancePoints]
    .map((pt) => {
      const tsMs = Date.parse(pt.recordedAt);
      return { pt, tsMs };
    })
    .filter((entry) => Number.isFinite(entry.tsMs) && Number.isFinite(entry.pt.lat) && Number.isFinite(entry.pt.lng))
    .sort((a, b) => a.tsMs - b.tsMs);

  // Deduplicate identical timestamp + coordinates (within 1s and ~2m)
  const deduped: Array<{ pt: MissionTrailPoint; tsMs: number }> = [];
  for (const entry of combined) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      Math.abs(entry.tsMs - prev.tsMs) < 1000 &&
      haversineMeters(prev.pt.lat, prev.pt.lng, entry.pt.lat, entry.pt.lng) < 2
    ) {
      // Keep the richer point if one is check-in/out or has speed/battery
      const prevScore =
        (prev.pt.source === 'CHECK_IN' || prev.pt.source === 'CHECK_OUT' ? 2 : 0) +
        (prev.pt.batteryPct !== undefined ? 1 : 0);
      const nextScore =
        (entry.pt.source === 'CHECK_IN' || entry.pt.source === 'CHECK_OUT' ? 2 : 0) +
        (entry.pt.batteryPct !== undefined ? 1 : 0);
      if (nextScore >= prevScore) {
        deduped[deduped.length - 1] = entry;
      }
      continue;
    }
    deduped.push(entry);
  }

  let cumulativeDistanceM = 0;
  return deduped.map((entry, idx) => {
    const prev = idx > 0 ? deduped[idx - 1] : null;
    const next = idx < deduped.length - 1 ? deduped[idx + 1] : null;
    let derivedSpeed = entry.pt.speedMps;
    let derivedBearing = entry.pt.bearingDeg;

    if (prev) {
      const dist = haversineMeters(prev.pt.lat, prev.pt.lng, entry.pt.lat, entry.pt.lng);
      cumulativeDistanceM += dist;
      const dtSec = (entry.tsMs - prev.tsMs) / 1000;
      if (derivedSpeed === undefined && dtSec > 0 && dist > 1) {
        derivedSpeed = Math.round((dist / dtSec) * 10) / 10;
      }
      if (derivedBearing === undefined && dist > 1) {
        derivedBearing = Math.round(
          computeBearingDeg(prev.pt.lat, prev.pt.lng, entry.pt.lat, entry.pt.lng)
        );
      }
    } else if (next && derivedBearing === undefined) {
      const dist = haversineMeters(entry.pt.lat, entry.pt.lng, next.pt.lat, next.pt.lng);
      if (dist > 1) {
        derivedBearing = Math.round(
          computeBearingDeg(entry.pt.lat, entry.pt.lng, next.pt.lat, next.pt.lng)
        );
      }
    }

    return {
      ...entry.pt,
      speedMps: derivedSpeed ?? 0,
      bearingDeg: derivedBearing ?? 0,
      tsMs: entry.tsMs,
      cumulativeDistanceM,
    };
  });
}

/**
 * Smoothly interpolates marker position and telemetry along the mission timeline
 * for a given progress ratio in [0, 1].
 */
export function interpolateTimeline(
  points: PlaybackPoint[],
  progress: number
): InterpolatedPlaybackState | null {
  if (points.length === 0) return null;
  const clamped = Math.max(0, Math.min(1, progress));

  if (points.length === 1) {
    const p = points[0];
    return {
      lat: p.lat,
      lng: p.lng,
      tsMs: p.tsMs,
      recordedAt: p.recordedAt,
      speedMps: p.speedMps ?? 0,
      bearingDeg: p.bearingDeg ?? 0,
      batteryPct: p.batteryPct ?? null,
      accuracyM: p.accuracyM ?? null,
      distanceTraveledM: 0,
      isMockLocation: Boolean(p.isMockLocation),
      progress: clamped,
      activeSegmentIndex: 0,
      nearestCheckpoint: p,
    };
  }

  const startMs = points[0].tsMs;
  const endMs = points[points.length - 1].tsMs;
  const totalMs = endMs - startMs;

  // Fallback to index-based interpolation if all points share an identical timestamp
  if (totalMs <= 0) {
    const scaled = clamped * (points.length - 1);
    const idx = Math.min(points.length - 2, Math.floor(scaled));
    const localT = scaled - idx;
    const a = points[idx];
    const b = points[idx + 1];
    return buildInterpolatedPair(a, b, localT, clamped, idx);
  }

  const targetMs = startMs + totalMs * clamped;
  let segIdx = 0;
  for (let i = 0; i < points.length - 1; i++) {
    if (points[i + 1].tsMs >= targetMs) {
      segIdx = i;
      break;
    }
    segIdx = i;
  }

  const a = points[segIdx];
  const b = points[segIdx + 1];
  const segSpan = b.tsMs - a.tsMs;
  const localT = segSpan > 0 ? Math.max(0, Math.min(1, (targetMs - a.tsMs) / segSpan)) : 0;

  return buildInterpolatedPair(a, b, localT, clamped, segIdx);
}

function buildInterpolatedPair(
  a: PlaybackPoint,
  b: PlaybackPoint,
  t: number,
  progress: number,
  activeSegmentIndex: number
): InterpolatedPlaybackState {
  const lat = a.lat + (b.lat - a.lat) * t;
  const lng = a.lng + (b.lng - a.lng) * t;
  const tsMs = Math.round(a.tsMs + (b.tsMs - a.tsMs) * t);
  const segDist = haversineMeters(a.lat, a.lng, b.lat, b.lng);
  const distanceTraveledM = a.cumulativeDistanceM + segDist * t;
  const bearingDeg =
    segDist > 1
      ? Math.round(computeBearingDeg(a.lat, a.lng, b.lat, b.lng))
      : (t < 0.5 ? a.bearingDeg : b.bearingDeg) ?? 0;

  const speedMps =
    Math.round(((a.speedMps ?? 0) + ((b.speedMps ?? 0) - (a.speedMps ?? 0)) * t) * 10) / 10;

  const batteryPct =
    a.batteryPct !== undefined && b.batteryPct !== undefined
      ? Math.round(a.batteryPct + (b.batteryPct - a.batteryPct) * t)
      : (t < 0.5 ? a.batteryPct : b.batteryPct) ?? null;

  const accuracyM =
    a.accuracyM !== undefined && b.accuracyM !== undefined
      ? Math.round(a.accuracyM + (b.accuracyM - a.accuracyM) * t)
      : (t < 0.5 ? a.accuracyM : b.accuracyM) ?? null;

  return {
    lat,
    lng,
    tsMs,
    recordedAt: new Date(tsMs).toISOString(),
    speedMps,
    bearingDeg,
    batteryPct,
    accuracyM,
    distanceTraveledM,
    isMockLocation: Boolean(t < 0.5 ? a.isMockLocation : b.isMockLocation),
    progress,
    activeSegmentIndex,
    nearestCheckpoint: t < 0.5 ? a : b,
  };
}

export function formatDurationMs(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function exportMissionRouteCsv(
  mission: MissionRecord,
  points: PlaybackPoint[]
): void {
  if (points.length === 0) return;
  const header = [
    'mission_ref',
    'recorded_at',
    'source',
    'lat',
    'lng',
    'speed_mps',
    'bearing_deg',
    'battery_pct',
    'accuracy_m',
    'cumulative_distance_m',
    'is_mock',
    'label',
  ];
  const rows = points.map((p) =>
    [
      mission.referenceCode,
      p.recordedAt,
      p.source,
      p.lat.toFixed(6),
      p.lng.toFixed(6),
      p.speedMps ?? '',
      p.bearingDeg ?? '',
      p.batteryPct ?? '',
      p.accuracyM ?? '',
      Math.round(p.cumulativeDistanceM),
      Boolean(p.isMockLocation),
      `"${(p.labelEn ?? '').replace(/"/g, '""')}"`,
    ].join(',')
  );
  const blob = new Blob([[header.join(','), ...rows].join('\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${mission.referenceCode}_route_history.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportMissionRouteGpx(
  mission: MissionRecord,
  points: PlaybackPoint[]
): void {
  if (points.length === 0) return;
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const trkpts = points
    .map(
      (p) =>
        `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}"><time>${esc(
          p.recordedAt
        )}</time></trkpt>`
    )
    .join('\n');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="FieldMission" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${esc(mission.referenceCode)} - ${esc(mission.titleEn)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
  const blob = new Blob([gpx], { type: 'application/gpx+xml;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${mission.referenceCode}_route_history.gpx`;
  a.click();
  URL.revokeObjectURL(url);
}
