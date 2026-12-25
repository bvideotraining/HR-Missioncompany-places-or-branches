import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Battery,
  CloudSun,
  Compass,
  Crosshair,
  Download,
  History,
  MapPin,
  Navigation,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Search,
  ShieldAlert,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type {
  AppLocale,
  AttendanceEvent,
  LiveEmployeeState,
  MissionRecord,
  MissionTrailPoint,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { STATUS_LABELS, formatDateTime, formatTime, t } from '../i18n';
import { isInsideEgypt } from '../egyptGeo';
import { appendMissionTrailPoint, getMissionTrail } from '../firestoreRepo';
import {
  buildPlaybackTimeline,
  exportMissionRouteCsv,
  exportMissionRouteGpx,
  formatDurationMs,
  haversineMeters,
  interpolateTimeline,
  type PlaybackPoint,
} from '../missionTrail';

interface LiveMapViewProps {
  locale: AppLocale;
  actor: UserRecord;
  categories: WorkerCategoryPolicy[];
  users: UserRecord[];
  missions: MissionRecord[];
  attendance?: AttendanceEvent[];
  livePositions: LiveEmployeeState[];
  wsConnected: boolean;
  telemetryRunning: boolean;
  onToggleTelemetry: () => void;
}

type MapMode = 'LIVE' | 'PLAYBACK';
type MissionScopeFilter = 'COMPLETED' | 'ALL';

const PLAYBACK_SPEEDS = [0.5, 1, 2, 5, 10] as const;
const BASE_PLAYBACK_DURATION_MS = 24000;

function formatDistance(meters: number, locale: AppLocale): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} ${locale === 'ar' ? 'كم' : 'km'}`;
  }
  return `${Math.round(meters)} ${locale === 'ar' ? 'م' : 'm'}`;
}

export function LiveMapView({
  locale,
  actor,
  categories,
  users,
  missions,
  attendance = [],
  livePositions,
  wsConnected,
  telemetryRunning,
  onToggleTelemetry,
}: LiveMapViewProps) {
  const copy = t(locale);
  const isAr = locale === 'ar';
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const playbackMarkerRef = useRef<L.Marker | null>(null);
  const traveledLineRef = useRef<L.Polyline | null>(null);

  const [mode, setMode] = useState<MapMode>('LIVE');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | WorkerCategoryCode>('ALL');
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(
    livePositions[0]?.employeeId ?? null
  );
  const [loggingPoint, setLoggingPoint] = useState(false);
  const [liveActionNotice, setLiveActionNotice] = useState<string | null>(null);

  // Playback state
  const [missionScope, setMissionScope] = useState<MissionScopeFilter>('COMPLETED');
  const [missionSearch, setMissionSearch] = useState('');
  const [selectedPlaybackMissionId, setSelectedPlaybackMissionId] = useState<string | null>(null);
  const [trailLoading, setTrailLoading] = useState(false);
  const [trailError, setTrailError] = useState<string | null>(null);
  const [storedTrailsVersion, setStoredTrailsVersion] = useState(0);
  const trailCacheRef = useRef<Map<string, MissionTrailPoint[]>>(new Map());

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [progress, setProgress] = useState(0);
  const [followMarker, setFollowMarker] = useState(false);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const autoFitMissionRef = useRef<string | null>(null);

  const categoryMap = useMemo(() => {
    const m = new Map<WorkerCategoryCode, WorkerCategoryPolicy>();
    categories.forEach((c) => m.set(c.code, c));
    return m;
  }, [categories]);

  const userMap = useMemo(() => {
    const m = new Map<string, UserRecord>();
    users.forEach((u) => m.set(u.id, u));
    return m;
  }, [users]);

  const missionMap = useMemo(() => {
    const m = new Map<string, MissionRecord>();
    missions.forEach((ms) => m.set(ms.id, ms));
    return m;
  }, [missions]);

  const filteredPositions = useMemo(() => {
    if (categoryFilter === 'ALL') return livePositions;
    return livePositions.filter((p) => p.workerCategory === categoryFilter);
  }, [livePositions, categoryFilter]);

  const selectedPos = useMemo(() => {
    return (
      filteredPositions.find((p) => p.employeeId === selectedEmpId) ??
      filteredPositions[0] ??
      null
    );
  }, [filteredPositions, selectedEmpId]);

  const completedMissionCount = useMemo(
    () => missions.filter((m) => m.status === 'COMPLETED').length,
    [missions]
  );

  // Playback mission list
  const playbackMissionList = useMemo(() => {
    const q = missionSearch.trim().toLowerCase();
    return missions
      .filter((m) => (missionScope === 'COMPLETED' ? m.status === 'COMPLETED' : true))
      .filter((m) => {
        if (!q) return true;
        const emp = userMap.get(m.employeeId);
        const hay = [
          m.referenceCode,
          m.titleEn,
          m.titleAr,
          m.destinationAddressEn,
          m.destinationAddressAr,
          emp?.fullNameEn ?? '',
          emp?.fullNameAr ?? '',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aTime = a.completedAt ?? a.startedAt ?? a.scheduledStartAt ?? '';
        const bTime = b.completedAt ?? b.startedAt ?? b.scheduledStartAt ?? '';
        return bTime.localeCompare(aTime);
      });
  }, [missions, missionScope, missionSearch, userMap]);

  // Select default mission when entering playback mode
  useEffect(() => {
    if (mode !== 'PLAYBACK') return;
    if (
      selectedPlaybackMissionId &&
      playbackMissionList.some((m) => m.id === selectedPlaybackMissionId)
    ) {
      return;
    }
    setSelectedPlaybackMissionId(playbackMissionList[0]?.id ?? null);
  }, [mode, playbackMissionList, selectedPlaybackMissionId]);

  const activePlaybackMission = useMemo(
    () =>
      selectedPlaybackMissionId ? missionMap.get(selectedPlaybackMissionId) ?? null : null,
    [selectedPlaybackMissionId, missionMap]
  );

  // Lazy-fetch mission trail from Firestore ONLY when mission is selected in Playback mode
  useEffect(() => {
    if (mode !== 'PLAYBACK' || !activePlaybackMission) return;
    const missionId = activePlaybackMission.id;
    setIsPlaying(false);
    setProgress(0);
    setTrailError(null);

    if (trailCacheRef.current.has(missionId)) {
      setTrailLoading(false);
      return;
    }

    let cancelled = false;
    setTrailLoading(true);
    getMissionTrail(missionId)
      .then((rec) => {
        if (cancelled) return;
        trailCacheRef.current.set(missionId, rec?.points ?? []);
        setStoredTrailsVersion((v) => v + 1);
      })
      .catch((err) => {
        if (cancelled) return;
        trailCacheRef.current.set(missionId, []);
        setTrailError(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر تحميل سجل مسار المهمة.'
              : 'Unable to load mission route trail.'
        );
      })
      .finally(() => {
        if (!cancelled) setTrailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, activePlaybackMission, isAr]);

  // Build chronological timeline merging stored trail + linked attendance events
  const timelinePoints = useMemo<PlaybackPoint[]>(() => {
    if (!activePlaybackMission) return [];
    const stored = trailCacheRef.current.get(activePlaybackMission.id) ?? [];
    return buildPlaybackTimeline(activePlaybackMission, stored, attendance);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePlaybackMission, attendance, storedTrailsVersion]);

  const totalDistanceM =
    timelinePoints.length > 0
      ? timelinePoints[timelinePoints.length - 1].cumulativeDistanceM
      : 0;

  const totalDurationMs =
    timelinePoints.length >= 2
      ? Math.max(0, timelinePoints[timelinePoints.length - 1].tsMs - timelinePoints[0].tsMs)
      : 0;

  const interpolated = useMemo(
    () => interpolateTimeline(timelinePoints, progress),
    [timelinePoints, progress]
  );

  // Stop playback when leaving playback mode
  useEffect(() => {
    if (mode !== 'PLAYBACK' && isPlaying) {
      setIsPlaying(false);
    }
  }, [mode, isPlaying]);

  // Smooth requestAnimationFrame playback loop
  useEffect(() => {
    if (!isPlaying || mode !== 'PLAYBACK' || timelinePoints.length < 2) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameRef.current = null;
      return;
    }

    const tick = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      }
      const deltaMs = now - lastFrameRef.current;
      lastFrameRef.current = now;

      setProgress((prev) => {
        const next = prev + (deltaMs * playbackSpeed) / BASE_PLAYBACK_DURATION_MS;
        if (next >= 1) {
          setIsPlaying(false);
          return 1;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameRef.current = null;
    };
  }, [isPlaying, mode, playbackSpeed, timelinePoints.length]);

  // Keyboard shortcut: Space toggles playback in Route Playback mode
  useEffect(() => {
    if (mode !== 'PLAYBACK') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.code === 'Space' && timelinePoints.length >= 2) {
        e.preventDefault();
        setProgress((prev) => (prev >= 1 ? 0 : prev));
        setIsPlaying((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, timelinePoints.length]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [30.025, 31.22],
      zoom: 11,
      zoomControl: true,
    });
    const streetLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19,
      }
    );
    const topoLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19,
      }
    );
    const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    });

    streetLayer.addTo(map);
    L.control
      .layers(
        {
          Street: streetLayer,
          Topographic: topoLayer,
          OpenStreetMap: osmLayer,
        },
        undefined,
        { position: 'topright', collapsed: true }
      )
      .addTo(map);

    layersRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!mapRef.current || mode !== 'LIVE') return;
          const userLat = pos.coords.latitude;
          const userLng = pos.coords.longitude;
          if (isInsideEgypt(userLat, userLng)) {
            mapRef.current.flyTo([userLat, userLng], 12, { duration: 0.6 });
          }
        },
        () => undefined,
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 }
      );
    }

    return () => {
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
      playbackMarkerRef.current = null;
      traveledLineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatically center in LIVE mode
  const autoCenteredEmpRef = useRef<string | null>(null);
  useEffect(() => {
    if (mode !== 'LIVE' || !mapRef.current || !selectedPos) return;
    if (actor.role === 'EMPLOYEE' && autoCenteredEmpRef.current !== actor.id) {
      autoCenteredEmpRef.current = actor.id;
      mapRef.current.flyTo([selectedPos.lat, selectedPos.lng], 13, { duration: 0.5 });
    } else if (!autoCenteredEmpRef.current) {
      autoCenteredEmpRef.current = selectedPos.employeeId;
      mapRef.current.setView([selectedPos.lat, selectedPos.lng], 11);
    }
  }, [mode, actor.id, actor.role, selectedPos]);

  const fitPlaybackBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map || !activePlaybackMission) return;
    const coords: [number, number][] = timelinePoints.map((pt) => [pt.lat, pt.lng]);
    coords.push([activePlaybackMission.destinationLat, activePlaybackMission.destinationLng]);
    if (coords.length === 1) {
      map.flyTo(coords[0], 14, { duration: 0.5 });
      return;
    }
    const bounds = L.latLngBounds(coords);
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
  }, [activePlaybackMission, timelinePoints]);

  // Fit bounds when mission route finishes loading in playback mode
  useEffect(() => {
    if (mode !== 'PLAYBACK' || !activePlaybackMission || trailLoading) return;
    const key = `${activePlaybackMission.id}:${timelinePoints.length}`;
    if (autoFitMissionRef.current === key) return;
    autoFitMissionRef.current = key;
    fitPlaybackBounds();
  }, [mode, activePlaybackMission, trailLoading, timelinePoints.length, fitPlaybackBounds]);

  // Render LIVE mode layers
  useEffect(() => {
    const group = layersRef.current;
    if (!group || !mapRef.current || mode !== 'LIVE') return;
    group.clearLayers();
    playbackMarkerRef.current = null;
    traveledLineRef.current = null;

    const visibleMissionIds = new Set(filteredPositions.map((p) => p.missionId).filter(Boolean));
    missions.forEach((mission) => {
      if (!visibleMissionIds.has(mission.id) && categoryFilter !== 'ALL') return;
      const isSelected = selectedPos?.missionId === mission.id;
      L.circle([mission.destinationLat, mission.destinationLng], {
        radius: mission.geofenceRadiusM,
        color: isSelected ? '#0F4C81' : '#64748B',
        weight: isSelected ? 2 : 1,
        fillColor: isSelected ? '#0F4C81' : '#94A3B8',
        fillOpacity: isSelected ? 0.14 : 0.06,
      }).addTo(group);

      L.circleMarker([mission.destinationLat, mission.destinationLng], {
        radius: 4,
        color: '#FFFFFF',
        weight: 1.5,
        fillColor: isSelected ? '#0F4C81' : '#475569',
        fillOpacity: 1,
      }).addTo(group);
    });

    filteredPositions.forEach((pos) => {
      const user = userMap.get(pos.employeeId);
      const cat = categoryMap.get(pos.workerCategory);
      const color = pos.isMockLocation ? '#B91C1C' : cat?.colorHex ?? '#0F4C81';
      const isSelected = selectedPos?.employeeId === pos.employeeId;
      const initials = (user?.fullNameEn ?? 'FM')
        .split(' ')
        .slice(0, 2)
        .map((s) => s[0])
        .join('')
        .toUpperCase();

      const icon = L.divIcon({
        className: 'fm-custom-pin',
        html: `<div style="
          width:${isSelected ? 34 : 28}px;
          height:${isSelected ? 34 : 28}px;
          border-radius:9999px;
          background:${color};
          color:#FFFFFF;
          display:flex;
          align-items:center;
          justify-content:center;
          font-size:${isSelected ? 11 : 10}px;
          font-weight:700;
          border:${isSelected ? '3px' : '2px'} solid #FFFFFF;
          box-shadow:0 3px 10px rgba(15,23,42,0.28);
        ">${initials}</div>`,
        iconSize: [isSelected ? 34 : 28, isSelected ? 34 : 28],
        iconAnchor: [isSelected ? 17 : 14, isSelected ? 17 : 14],
      });

      const marker = L.marker([pos.lat, pos.lng], { icon });
      marker.on('click', () => setSelectedEmpId(pos.employeeId));
      marker.addTo(group);
    });
  }, [mode, filteredPositions, missions, selectedPos, userMap, categoryMap, categoryFilter]);

  // Render static PLAYBACK layers (destination geofence, full route, start/end, clickable checkpoints)
  useEffect(() => {
    const group = layersRef.current;
    if (!group || !mapRef.current || mode !== 'PLAYBACK') return;
    group.clearLayers();
    playbackMarkerRef.current = null;
    traveledLineRef.current = null;

    if (!activePlaybackMission) return;

    // Destination geofence circle
    L.circle([activePlaybackMission.destinationLat, activePlaybackMission.destinationLng], {
      radius: activePlaybackMission.geofenceRadiusM,
      color: '#0F4C81',
      weight: 2,
      fillColor: '#0F4C81',
      fillOpacity: 0.12,
    }).addTo(group);

    const destIcon = L.divIcon({
      className: 'fm-playback-dest',
      html: `<div style="
        width:26px;height:26px;border-radius:9999px;
        background:#0F4C81;color:#FFFFFF;
        display:flex;align-items:center;justify-content:center;
        font-size:10px;font-weight:700;border:2px solid #FFFFFF;
        box-shadow:0 2px 8px rgba(15,23,42,0.28);
      ">D</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    L.marker([activePlaybackMission.destinationLat, activePlaybackMission.destinationLng], {
      icon: destIcon,
    })
      .bindPopup(
        `<div style="font-size:12px"><strong>${activePlaybackMission.referenceCode}</strong><br/>${
          isAr ? activePlaybackMission.destinationAddressAr : activePlaybackMission.destinationAddressEn
        }</div>`
      )
      .addTo(group);

    if (timelinePoints.length === 0) return;

    // Full historical dashed baseline polyline
    if (timelinePoints.length > 1) {
      L.polyline(
        timelinePoints.map((pt) => [pt.lat, pt.lng] as [number, number]),
        {
          color: '#64748B',
          weight: 3,
          opacity: 0.45,
          dashArray: '6, 6',
        }
      ).addTo(group);
    }

    // Traveled solid polyline (updated dynamically on every frame without clearing layer group)
    const traveledLine = L.polyline([], {
      color: '#0F4C81',
      weight: 4,
      opacity: 0.92,
    }).addTo(group);
    traveledLineRef.current = traveledLine;

    // Checkpoint dots along the trail (clickable to jump timeline)
    const startMs = timelinePoints[0].tsMs;
    const endMs = timelinePoints[timelinePoints.length - 1].tsMs;
    const span = Math.max(1, endMs - startMs);

    timelinePoints.forEach((pt, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === timelinePoints.length - 1 && timelinePoints.length > 1;
      const dotColor = pt.isMockLocation
        ? '#B91C1C'
        : pt.source === 'CHECK_IN'
          ? '#15803D'
          : pt.source === 'CHECK_OUT'
            ? '#0F172A'
            : '#0284C7';

      if (isStart || isEnd) {
        const badgeIcon = L.divIcon({
          className: 'fm-playback-anchor',
          html: `<div style="
            width:24px;height:24px;border-radius:9999px;
            background:${isStart ? '#15803D' : '#0F172A'};
            color:#FFFFFF;display:flex;align-items:center;justify-content:center;
            font-size:10px;font-weight:700;border:2px solid #FFFFFF;
            box-shadow:0 2px 6px rgba(15,23,42,0.3);
          ">${isStart ? 'S' : 'E'}</div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        const m = L.marker([pt.lat, pt.lng], { icon: badgeIcon }).addTo(group);
        m.on('click', () => {
          setIsPlaying(false);
          setProgress(isStart ? 0 : 1);
        });
      } else {
        const cm = L.circleMarker([pt.lat, pt.lng], {
          radius: pt.source === 'CHECK_IN' || pt.source === 'CHECK_OUT' || pt.isMockLocation ? 6 : 4,
          color: '#FFFFFF',
          weight: 1.5,
          fillColor: dotColor,
          fillOpacity: 0.95,
        }).addTo(group);
        cm.on('click', () => {
          setIsPlaying(false);
          const ratio =
            endMs === startMs ? idx / (timelinePoints.length - 1) : (pt.tsMs - startMs) / span;
          setProgress(Math.max(0, Math.min(1, ratio)));
        });
      }
    });

    // Dynamic animated cursor marker
    const cursorIcon = L.divIcon({
      className: 'fm-playback-cursor',
      html: `<div style="
        width:30px;height:30px;border-radius:9999px;
        background:#0F4C81;border:3px solid #FFFFFF;
        box-shadow:0 0 0 4px rgba(15,76,129,0.22),0 4px 12px rgba(15,23,42,0.35);
        display:flex;align-items:center;justify-content:center;
      "><div class="fm-bearing-arrow" style="
        width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;
        border-bottom:11px solid #FFFFFF;transform-origin:center 7px;
      "></div></div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    const cursor = L.marker([timelinePoints[0].lat, timelinePoints[0].lng], {
      icon: cursorIcon,
      zIndexOffset: 500,
    }).addTo(group);
    playbackMarkerRef.current = cursor;
  }, [mode, activePlaybackMission, timelinePoints, isAr]);

  // Update dynamic traveled line & playback cursor position smoothly on progress changes
  useEffect(() => {
    if (mode !== 'PLAYBACK' || !interpolated) return;
    const marker = playbackMarkerRef.current;
    const traveled = traveledLineRef.current;

    if (marker) {
      marker.setLatLng([interpolated.lat, interpolated.lng]);
      const el = marker.getElement();
      const arrow = el?.querySelector('.fm-bearing-arrow') as HTMLElement | null;
      if (arrow) {
        arrow.style.transform = `rotate(${interpolated.bearingDeg}deg)`;
      }
    }

    if (traveled) {
      const doneCoords: [number, number][] = timelinePoints
        .slice(0, interpolated.activeSegmentIndex + 1)
        .map((pt) => [pt.lat, pt.lng]);
      doneCoords.push([interpolated.lat, interpolated.lng]);
      traveled.setLatLngs(doneCoords);
    }

    if (followMarker && mapRef.current) {
      mapRef.current.panTo([interpolated.lat, interpolated.lng], { animate: false });
    }
  }, [mode, interpolated, timelinePoints, followMarker]);

  const handleFocusEmployee = (pos: LiveEmployeeState) => {
    setSelectedEmpId(pos.employeeId);
    mapRef.current?.flyTo([pos.lat, pos.lng], 13, { duration: 0.5 });
  };

  const handleLogCurrentGpsPoint = async (mission: MissionRecord, fallbackPos?: LiveEmployeeState | null) => {
    if (loggingPoint) return;
    setLoggingPoint(true);
    setLiveActionNotice(null);
    try {
      const getCoords = () =>
        new Promise<{ lat: number; lng: number; accuracyM: number; speedMps?: number; bearingDeg?: number }>(
          (resolve, reject) => {
            if (!navigator.geolocation) {
              if (fallbackPos) {
                resolve({
                  lat: fallbackPos.lat,
                  lng: fallbackPos.lng,
                  accuracyM: fallbackPos.accuracyM,
                  speedMps: fallbackPos.speedMps,
                  bearingDeg: fallbackPos.bearingDeg,
                });
                return;
              }
              reject(new Error(isAr ? 'متصفحك لا يدعم GPS.' : 'Geolocation unavailable.'));
              return;
            }
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                if (isInsideEgypt(pos.coords.latitude, pos.coords.longitude)) {
                  resolve({
                    lat: pos.coords.latitude,
                    lng: pos.coords.longitude,
                    accuracyM: Math.round(pos.coords.accuracy || 15),
                    speedMps: pos.coords.speed ?? 0,
                    bearingDeg: pos.coords.heading ?? 0,
                  });
                } else if (fallbackPos) {
                  resolve({
                    lat: fallbackPos.lat,
                    lng: fallbackPos.lng,
                    accuracyM: fallbackPos.accuracyM,
                    speedMps: fallbackPos.speedMps,
                    bearingDeg: fallbackPos.bearingDeg,
                  });
                } else {
                  resolve({
                    lat: mission.destinationLat,
                    lng: mission.destinationLng,
                    accuracyM: 25,
                  });
                }
              },
              () => {
                if (fallbackPos) {
                  resolve({
                    lat: fallbackPos.lat,
                    lng: fallbackPos.lng,
                    accuracyM: fallbackPos.accuracyM,
                    speedMps: fallbackPos.speedMps,
                    bearingDeg: fallbackPos.bearingDeg,
                  });
                } else {
                  resolve({
                    lat: mission.destinationLat,
                    lng: mission.destinationLng,
                    accuracyM: 25,
                  });
                }
              },
              { enableHighAccuracy: true, timeout: 5000, maximumAge: 10000 }
            );
          }
        );

      const coords = await getCoords();
      const saved = await appendMissionTrailPoint(
        {
          missionId: mission.id,
          employeeId: mission.employeeId,
          managerId: mission.managerId,
        },
        {
          lat: coords.lat,
          lng: coords.lng,
          recordedAt: new Date().toISOString(),
          source: 'GPS_PING',
          accuracyM: coords.accuracyM,
          speedMps: coords.speedMps ?? 0,
          bearingDeg: coords.bearingDeg ?? 0,
          batteryPct: fallbackPos?.batteryPct,
          labelAr: `نقطة GPS مسجلة`,
          labelEn: `Recorded GPS point`,
        }
      );
      trailCacheRef.current.set(mission.id, saved.points);
      setStoredTrailsVersion((v) => v + 1);
      setLiveActionNotice(
        isAr
          ? `تم حفظ نقطة GPS للمهمة ${mission.referenceCode}.`
          : `Saved GPS checkpoint for ${mission.referenceCode}.`
      );
    } catch (err) {
      setLiveActionNotice(
        err instanceof Error ? err.message : isAr ? 'تعذر حفظ النقطة.' : 'Failed to save GPS point.'
      );
    } finally {
      setLoggingPoint(false);
    }
  };

  const handleStepCheckpoint = (dir: -1 | 1) => {
    if (timelinePoints.length < 2) return;
    setIsPlaying(false);
    const startMs = timelinePoints[0].tsMs;
    const endMs = timelinePoints[timelinePoints.length - 1].tsMs;
    const span = Math.max(1, endMs - startMs);
    const targetMs = startMs + span * progress;

    if (dir === 1) {
      const nextIdx = timelinePoints.findIndex((pt) => pt.tsMs > targetMs + 250);
      const chosen = nextIdx === -1 ? timelinePoints.length - 1 : nextIdx;
      setProgress(
        endMs === startMs ? chosen / (timelinePoints.length - 1) : (timelinePoints[chosen].tsMs - startMs) / span
      );
    } else {
      let prevIdx = 0;
      for (let i = timelinePoints.length - 1; i >= 0; i--) {
        if (timelinePoints[i].tsMs < targetMs - 250) {
          prevIdx = i;
          break;
        }
      }
      setProgress(
        endMs === startMs ? prevIdx / (timelinePoints.length - 1) : (timelinePoints[prevIdx].tsMs - startMs) / span
      );
    }
  };

  const distanceToDestM =
    activePlaybackMission && interpolated
      ? haversineMeters(
          interpolated.lat,
          interpolated.lng,
          activePlaybackMission.destinationLat,
          activePlaybackMission.destinationLng
        )
      : null;

  return (
    <div className="space-y-4">
      {/* Mode Switcher + Toolbar Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Primary Mode Switch: Live Tracking vs Route Playback */}
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/80 p-1">
            <button
              type="button"
              onClick={() => setMode('LIVE')}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'LIVE'
                  ? 'bg-white text-[#0F4C81] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              {isAr ? 'التتبع الحي' : 'Live Tracking'}
            </button>
            <button
              type="button"
              onClick={() => setMode('PLAYBACK')}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'PLAYBACK'
                  ? 'bg-white text-[#0F4C81] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              {isAr ? 'إعادة تشغيل المسار' : 'Route Playback'}
              <span className="font-mono text-[11px] opacity-75 tabular-nums">
                ({completedMissionCount})
              </span>
            </button>
          </div>

          {mode === 'LIVE' && (
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
              <button
                type="button"
                onClick={() => setCategoryFilter('ALL')}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  categoryFilter === 'ALL'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {copy.allCategories}
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.code}
                  type="button"
                  onClick={() => setCategoryFilter(cat.code)}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    categoryFilter === cat.code
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isAr ? cat.nameAr : cat.nameEn}
                </button>
              ))}
            </div>
          )}
        </div>

        {mode === 'LIVE' ? (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Radio
                className={`h-3.5 w-3.5 ${
                  wsConnected && telemetryRunning ? 'text-[#15803D]' : 'text-slate-400'
                }`}
              />
              <span className="whitespace-nowrap">
                {wsConnected
                  ? telemetryRunning
                    ? copy.wsLive
                    : copy.wsPaused
                  : copy.wsReconnecting}
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleTelemetry}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50"
            >
              {telemetryRunning ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {telemetryRunning ? copy.pauseStream : copy.resumeStream}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activePlaybackMission}
              onClick={fitPlaybackBounds}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Crosshair className="h-3.5 w-3.5" />
              {isAr ? 'ملاءمة المسار' : 'Fit Route'}
            </button>

            <button
              type="button"
              disabled={!activePlaybackMission || timelinePoints.length === 0}
              onClick={() =>
                activePlaybackMission && exportMissionRouteGpx(activePlaybackMission, timelinePoints)
              }
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              GPX
            </button>

            <button
              type="button"
              disabled={!activePlaybackMission || timelinePoints.length === 0}
              onClick={() =>
                activePlaybackMission && exportMissionRouteCsv(activePlaybackMission, timelinePoints)
              }
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          </div>
        )}
      </div>

      {liveActionNotice && mode === 'LIVE' && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-700">
          {liveActionNotice}
        </div>
      )}

      {/* Main split viewport: Interactive Map + Sidebar */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Map panel */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-8">
          <div ref={mapContainerRef} className="h-[480px] w-full lg:h-[520px]" />

          {/* LIVE mode focused employee readout */}
          {mode === 'LIVE' && selectedPos && (
            <div className="border-t border-slate-200 bg-white px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span>
                      {isAr
                        ? userMap.get(selectedPos.employeeId)?.fullNameAr
                        : userMap.get(selectedPos.employeeId)?.fullNameEn}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-normal text-slate-600">
                      {isAr
                        ? categoryMap.get(selectedPos.workerCategory)?.nameAr
                        : categoryMap.get(selectedPos.workerCategory)?.nameEn}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span>{STATUS_LABELS[selectedPos.status][locale]}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {selectedPos.lat.toFixed(4)}, {selectedPos.lng.toFixed(4)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {isInsideEgypt(selectedPos.lat, selectedPos.lng)
                        ? copy.withinGeofence
                        : copy.outsideGeofence}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 tabular-nums">
                  <div className="flex items-center gap-1">
                    <Navigation className="h-3.5 w-3.5 text-slate-400" />
                    <span>
                      {selectedPos.speedMps} {copy.mps}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Battery className="h-3.5 w-3.5 text-slate-400" />
                    <span>{selectedPos.batteryPct}%</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <CloudSun
                      className={`h-3.5 w-3.5 ${
                        selectedPos.isSevereWeather ? 'text-[#B91C1C]' : 'text-slate-400'
                      }`}
                    />
                    <span
                      className={selectedPos.isSevereWeather ? 'font-semibold text-[#B91C1C]' : ''}
                    >
                      {selectedPos.lastWeatherTempC}°C ·{' '}
                      {isAr
                        ? selectedPos.lastWeatherConditionAr
                        : selectedPos.lastWeatherConditionEn}
                    </span>
                  </div>

                  {selectedPos.missionId && missionMap.get(selectedPos.missionId) && (
                    <button
                      type="button"
                      disabled={loggingPoint}
                      onClick={() =>
                        handleLogCurrentGpsPoint(
                          missionMap.get(selectedPos.missionId!)!,
                          selectedPos
                        )
                      }
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:opacity-50"
                    >
                      <MapPin className="h-3 w-3" />
                      {loggingPoint
                        ? isAr
                          ? 'جاري الحفظ...'
                          : 'Saving...'
                        : isAr
                          ? 'تسجيل نقطة للمسار'
                          : 'Log GPS Point'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* PLAYBACK mode Timeline Scrubber HUD */}
          {mode === 'PLAYBACK' && (
            <div className="border-t border-slate-200 bg-white px-4 py-3.5 space-y-3">
              {!activePlaybackMission ? (
                <div className="py-2 text-center text-xs text-slate-500">
                  {isAr
                    ? 'اختر مهمة من القائمة الجانبية لاستعراض مسارها الزمني.'
                    : 'Select a mission from the sidebar to trace its GPS timeline.'}
                </div>
              ) : trailLoading ? (
                <div className="py-2 text-center text-xs text-slate-500">
                  {isAr ? 'جاري تحميل سجل الإحداثيات...' : 'Loading mission route history...'}
                </div>
              ) : (
                <>
                  {trailError && (
                    <div className="rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] text-[#B91C1C]">
                      {trailError}
                    </div>
                  )}

                  {timelinePoints.length < 2 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-[#92400E]">
                      <span>
                        {timelinePoints.length === 0
                          ? isAr
                            ? 'لا توجد نقاط GPS مسجلة لهذه المهمة بعد. تُسجل النقاط تلقائياً عند تسجيل الحضور/الانصراف المرتبط بالمهمة أو عبر زر تسجيل نقطة.'
                            : 'No historical GPS coordinates are recorded for this mission yet. Check-ins/check-outs linked to the mission record points automatically.'
                          : isAr
                            ? 'تم تسجيل نقطة GPS واحدة فقط لهذه المهمة — أضف نقطة أخرى لتتبع المسار المتحرك.'
                            : 'Only 1 GPS checkpoint is recorded for this mission — log another point to animate the route.'}
                      </span>
                      <button
                        type="button"
                        disabled={loggingPoint}
                        onClick={() => handleLogCurrentGpsPoint(activePlaybackMission)}
                        className="shrink-0 whitespace-nowrap rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#92400E] hover:bg-amber-100 disabled:opacity-50"
                      >
                        {loggingPoint
                          ? isAr
                            ? 'جاري الحفظ...'
                            : 'Saving...'
                          : isAr
                            ? 'تسجيل نقطة GPS حالية'
                            : 'Log Current GPS Point'}
                      </button>
                    </div>
                  )}

                  {/* Scrubber Track + Checkpoint Ticks */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                      <span className="font-mono font-medium text-slate-800">
                        {interpolated ? formatDateTime(interpolated.recordedAt, locale) : '—'}
                      </span>
                      <span className="font-mono">
                        {formatDurationMs(totalDurationMs * progress)} /{' '}
                        {formatDurationMs(totalDurationMs)}
                        {' · '}
                        {formatDistance(interpolated?.distanceTraveledM ?? 0, locale)} /{' '}
                        {formatDistance(totalDistanceM, locale)}
                      </span>
                    </div>

                    <div className="relative flex items-center py-1">
                      <input
                        type="range"
                        min={0}
                        max={1000}
                        value={Math.round(progress * 1000)}
                        disabled={timelinePoints.length < 2}
                        onChange={(e) => {
                          setIsPlaying(false);
                          setProgress(Number(e.target.value) / 1000);
                        }}
                        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-[#0F4C81] disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={isAr ? 'شريط الزمن للمسار' : 'Mission route timeline scrubber'}
                      />
                      {timelinePoints.length >= 2 && (
                        <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
                          {timelinePoints.map((pt, idx) => {
                            const startMs = timelinePoints[0].tsMs;
                            const endMs = timelinePoints[timelinePoints.length - 1].tsMs;
                            const pct =
                              endMs === startMs
                                ? (idx / (timelinePoints.length - 1)) * 100
                                : ((pt.tsMs - startMs) / (endMs - startMs)) * 100;
                            const color = pt.isMockLocation
                              ? '#B91C1C'
                              : pt.source === 'CHECK_IN'
                                ? '#15803D'
                                : pt.source === 'CHECK_OUT'
                                  ? '#0F172A'
                                  : '#0284C7';
                            return (
                              <span
                                key={`${pt.recordedAt}-${idx}`}
                                className="absolute h-2.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-80"
                                style={{ left: `${pct}%`, backgroundColor: color }}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Playback Transport Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={timelinePoints.length < 2}
                        onClick={() => {
                          setIsPlaying(false);
                          setProgress(0);
                        }}
                        className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        title={isAr ? 'إعادة من البداية' : 'Restart'}
                        aria-label={isAr ? 'إعادة من البداية' : 'Restart'}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={timelinePoints.length < 2}
                        onClick={() => handleStepCheckpoint(-1)}
                        className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        title={isAr ? 'النقطة السابقة' : 'Previous Checkpoint'}
                        aria-label={isAr ? 'النقطة السابقة' : 'Previous Checkpoint'}
                      >
                        <SkipBack className="h-3.5 w-3.5 rtl:rotate-180" />
                      </button>

                      <button
                        type="button"
                        disabled={timelinePoints.length < 2}
                        onClick={() => {
                          if (progress >= 1) setProgress(0);
                          setIsPlaying((p) => !p);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-40"
                      >
                        {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        {isPlaying
                          ? isAr
                            ? 'إيقاف'
                            : 'Pause'
                          : isAr
                            ? 'تشغيل'
                            : 'Play'}
                      </button>

                      <button
                        type="button"
                        disabled={timelinePoints.length < 2}
                        onClick={() => handleStepCheckpoint(1)}
                        className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        title={isAr ? 'النقطة التالية' : 'Next Checkpoint'}
                        aria-label={isAr ? 'النقطة التالية' : 'Next Checkpoint'}
                      >
                        <SkipForward className="h-3.5 w-3.5 rtl:rotate-180" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5">
                        {PLAYBACK_SPEEDS.map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => setPlaybackSpeed(sp)}
                            className={`rounded-md px-2 py-1 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                              playbackSpeed === sp
                                ? 'bg-white text-[#0F4C81] shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {sp}x
                          </button>
                        ))}
                      </div>

                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
                        <input
                          type="checkbox"
                          checked={followMarker}
                          onChange={(e) => setFollowMarker(e.target.checked)}
                          className="rounded border-slate-300 text-[#0F4C81]"
                        />
                        {isAr ? 'تتبع المؤشر' : 'Follow'}
                      </label>
                    </div>
                  </div>

                  {/* Interpolated Live Telemetry Readout */}
                  {interpolated && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] text-slate-600 tabular-nums">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-mono text-slate-800">
                          {interpolated.lat.toFixed(5)}, {interpolated.lng.toFixed(5)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Navigation className="h-3 w-3 text-slate-400" />
                          {interpolated.speedMps} {copy.mps} (
                          {Math.round(interpolated.speedMps * 3.6)} {copy.kmh})
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Compass className="h-3 w-3 text-slate-400" />
                          {interpolated.bearingDeg}°
                        </span>
                        {interpolated.batteryPct !== null && (
                          <span className="inline-flex items-center gap-1">
                            <Battery className="h-3 w-3 text-slate-400" />
                            {interpolated.batteryPct}%
                          </span>
                        )}
                        {distanceToDestM !== null && (
                          <span
                            className={
                              distanceToDestM <= activePlaybackMission.geofenceRadiusM
                                ? 'font-medium text-[#15803D]'
                                : 'text-slate-600'
                            }
                          >
                            {isAr ? 'إلى الوجهة:' : 'To site:'}{' '}
                            {formatDistance(distanceToDestM, locale)}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {interpolated.isMockLocation && (
                          <span className="inline-flex items-center gap-1 font-medium text-[#B91C1C]">
                            <ShieldAlert className="h-3 w-3" />
                            {copy.mockDetected}
                          </span>
                        )}
                        {(isAr
                          ? interpolated.nearestCheckpoint.labelAr
                          : interpolated.nearestCheckpoint.labelEn) && (
                          <span className="max-w-[220px] truncate text-slate-500">
                            {isAr
                              ? interpolated.nearestCheckpoint.labelAr
                              : interpolated.nearestCheckpoint.labelEn}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Right/End Sidebar: Live Roster OR Completed Mission Route History */}
        <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-4">
          {mode === 'LIVE' ? (
            <>
              <div className="border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-900">
                  {isAr ? 'القوة الميدانية المتصلة' : 'Active Field Roster'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  {filteredPositions.length}{' '}
                  {isAr ? 'موظفًا ضمن النطاق المرئي' : 'staff within RBAC scope'}
                </p>
              </div>

              <div className="divide-y divide-slate-100 overflow-y-auto lg:max-h-[536px]">
                {filteredPositions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">{copy.noData}</div>
                ) : (
                  filteredPositions.map((pos) => {
                    const user = userMap.get(pos.employeeId);
                    const cat = categoryMap.get(pos.workerCategory);
                    const mission = pos.missionId ? missionMap.get(pos.missionId) : null;
                    const isActive = selectedPos?.employeeId === pos.employeeId;

                    return (
                      <button
                        key={pos.employeeId}
                        type="button"
                        onClick={() => handleFocusEmployee(pos)}
                        className={`w-full px-4 py-3 text-start transition-colors ${
                          isActive ? 'bg-[#EDF4FA]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-900">
                              {isAr ? user?.fullNameAr : user?.fullNameEn}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              {isAr ? cat?.nameAr : cat?.nameEn}
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span>{STATUS_LABELS[pos.status][locale]}</span>
                            </div>
                          </div>
                          <span
                            className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: pos.isMockLocation ? '#B91C1C' : cat?.colorHex }}
                            aria-hidden="true"
                          />
                        </div>

                        {mission && (
                          <div className="mt-1.5 truncate text-xs text-slate-700">
                            {isAr ? mission.titleAr : mission.titleEn}
                          </div>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                          <span>{pos.lastWeatherTempC}°C</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {pos.speedMps} {copy.mps}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{pos.batteryPct}%</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatTime(pos.recordedAt, locale)}</span>
                        </div>

                        {(pos.isSevereWeather || pos.isMockLocation) && (
                          <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-[#B91C1C]">
                            {pos.isMockLocation ? (
                              <ShieldAlert className="h-3.5 w-3.5" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {pos.isMockLocation ? copy.mockDetected : copy.severeAlert}
                            </span>
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <>
              <div className="space-y-2.5 border-b border-slate-200 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900">
                    {isAr ? 'سجل مسارات المهام' : 'Mission Route History'}
                  </h2>
                  <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setMissionScope('COMPLETED')}
                      className={`rounded px-2 py-0.5 font-medium ${
                        missionScope === 'COMPLETED'
                          ? 'bg-white text-[#0F4C81] shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {isAr ? 'المكتملة' : 'Completed'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMissionScope('ALL')}
                      className={`rounded px-2 py-0.5 font-medium ${
                        missionScope === 'ALL'
                          ? 'bg-white text-[#0F4C81] shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {isAr ? 'الكل' : 'All'}
                    </button>
                  </div>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={missionSearch}
                    onChange={(e) => setMissionSearch(e.target.value)}
                    placeholder={isAr ? 'بحث بالكود أو العنوان أو الموظف...' : 'Search ref, title, employee...'}
                    className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pe-3 ps-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>
              </div>

              <div className="divide-y divide-slate-100 overflow-y-auto lg:max-h-[540px]">
                {playbackMissionList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    {missionScope === 'COMPLETED'
                      ? isAr
                        ? 'لا توجد مهام مكتملة بعد. يمكنك التبديل إلى "الكل" لعرض المهام النشطة.'
                        : 'No completed missions yet. Switch to "All" to inspect active missions.'
                      : copy.noData}
                  </div>
                ) : (
                  playbackMissionList.map((m) => {
                    const emp = userMap.get(m.employeeId);
                    const cat = emp ? categoryMap.get(emp.workerCategory) : undefined;
                    const isSelected = activePlaybackMission?.id === m.id;
                    const attCount = attendance.filter((a) => a.missionId === m.id).length;
                    const cachedPts = trailCacheRef.current.get(m.id)?.length;

                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSelectedPlaybackMissionId(m.id)}
                        className={`w-full px-4 py-3 text-start transition-colors ${
                          isSelected ? 'bg-[#EDF4FA]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[11px] font-mono font-semibold text-[#0F4C81]">
                              <span>{m.referenceCode}</span>
                              <span className="font-sans font-normal text-slate-400">·</span>
                              <span
                                className={`font-sans font-medium ${
                                  m.status === 'COMPLETED'
                                    ? 'text-[#15803D]'
                                    : m.status === 'CANCELLED' || m.status === 'REJECTED'
                                      ? 'text-[#B91C1C]'
                                      : 'text-slate-600'
                                }`}
                              >
                                {STATUS_LABELS[m.status][locale]}
                              </span>
                            </div>
                            <div className="mt-0.5 truncate text-sm font-semibold text-slate-900">
                              {isAr ? m.titleAr : m.titleEn}
                            </div>
                          </div>
                          <span
                            className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: cat?.colorHex ?? '#0F4C81' }}
                            aria-hidden="true"
                          />
                        </div>

                        <div className="mt-1 truncate text-xs text-slate-600">
                          {emp ? (isAr ? emp.fullNameAr : emp.fullNameEn) : m.employeeId}
                          <span className="mx-1.5 text-slate-300">·</span>
                          {isAr ? m.destinationAddressAr : m.destinationAddressEn}
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400 tabular-nums">
                          <span>
                            {formatDateTime(m.completedAt ?? m.startedAt ?? m.scheduledStartAt, locale)}
                          </span>
                          <span>
                            {cachedPts !== undefined
                              ? `${Math.max(cachedPts, attCount)} pts`
                              : attCount > 0
                                ? `${attCount} check-ins`
                                : `${m.geofenceRadiusM}m`}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
