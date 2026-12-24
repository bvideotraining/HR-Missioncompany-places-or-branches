import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Battery,
  CloudSun,
  Navigation,
  Pause,
  Play,
  Radio,
  ShieldAlert,
} from 'lucide-react';
import type {
  AppLocale,
  LiveEmployeeState,
  LocationPing,
  MissionRecord,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { STATUS_LABELS, formatTime, t } from '../i18n';
import { isInsideEgypt } from '../egyptGeo';

interface LiveMapViewProps {
  locale: AppLocale;
  actor: UserRecord;
  categories: WorkerCategoryPolicy[];
  users: UserRecord[];
  missions: MissionRecord[];
  livePositions: LiveEmployeeState[];
  wsConnected: boolean;
  telemetryRunning: boolean;
  onToggleTelemetry: () => void;
}

export function LiveMapView({
  locale,
  actor,
  categories,
  users,
  missions,
  livePositions,
  wsConnected,
  telemetryRunning,
  onToggleTelemetry,
}: LiveMapViewProps) {
  const copy = t(locale);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | WorkerCategoryCode>('ALL');
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(
    livePositions[0]?.employeeId ?? null
  );
  const [trailPoints, setTrailPoints] = useState<LocationPing[]>([]);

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

  // Reset trail points when selection changes (positions are persisted directly in Firestore)
  useEffect(() => {
    setTrailPoints([]);
  }, [selectedPos?.missionId]);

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

    // Automatically center map on current device/employee location if available
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!mapRef.current) return;
          const userLat = pos.coords.latitude;
          const userLng = pos.coords.longitude;
          if (isInsideEgypt(userLat, userLng)) {
            mapRef.current.flyTo([userLat, userLng], 12, { duration: 0.6 });
          }
        },
        () => {
          // Keep active employee position center if browser GPS denied
        },
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 }
      );
    }

    return () => {
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  // Automatically center when switching to an employee actor or single-employee view
  const autoCenteredEmpRef = useRef<string | null>(null);
  useEffect(() => {
    if (!mapRef.current || !selectedPos) return;
    if (actor.role === 'EMPLOYEE' && autoCenteredEmpRef.current !== actor.id) {
      autoCenteredEmpRef.current = actor.id;
      mapRef.current.flyTo([selectedPos.lat, selectedPos.lng], 13, { duration: 0.5 });
    } else if (!autoCenteredEmpRef.current) {
      autoCenteredEmpRef.current = selectedPos.employeeId;
      mapRef.current.setView([selectedPos.lat, selectedPos.lng], 11);
    }
  }, [actor.id, actor.role, selectedPos]);

  // Re-render markers, geofences, and polyline trail
  useEffect(() => {
    const group = layersRef.current;
    if (!group || !mapRef.current) return;
    group.clearLayers();

    // Draw destination geofences for visible missions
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

    // Draw selected mission trail polyline
    if (trailPoints.length > 1) {
      const latlngs: [number, number][] = trailPoints.map((pt) => [pt.lat, pt.lng]);
      L.polyline(latlngs, {
        color: '#0F4C81',
        weight: 3,
        opacity: 0.85,
        dashArray: '6, 5',
      }).addTo(group);
    }

    // Draw category-coded employee markers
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
          border: ${isSelected ? '3px solid #FFFFFF' : '2px solid #FFFFFF'};
          box-shadow: 0 3px 10px rgba(15,23,42,0.28);
          transition: transform 150ms ease;
        ">${initials}</div>`,
        iconSize: [isSelected ? 34 : 28, isSelected ? 34 : 28],
        iconAnchor: [isSelected ? 17 : 14, isSelected ? 17 : 14],
      });

      const marker = L.marker([pos.lat, pos.lng], { icon });
      marker.on('click', () => {
        setSelectedEmpId(pos.employeeId);
      });
      marker.addTo(group);
    });
  }, [filteredPositions, missions, trailPoints, selectedPos, userMap, categoryMap, categoryFilter]);

  const handleFocusEmployee = (pos: LiveEmployeeState) => {
    setSelectedEmpId(pos.employeeId);
    mapRef.current?.flyTo([pos.lat, pos.lng], 13, { duration: 0.5 });
  };

  return (
    <div className="space-y-4">
      {/* Compact toolbar row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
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
              {locale === 'ar' ? cat.nameAr : cat.nameEn}
            </button>
          ))}
        </div>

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
      </div>

      {/* Main split viewport: Interactive Map + Live Roster Inspector */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Map panel */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-8">
          <div ref={mapContainerRef} className="h-[520px] w-full" />

          {/* Focused employee overlay readout at bottom of map */}
          {selectedPos && (
            <div className="border-t border-slate-200 bg-white px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span>
                      {locale === 'ar'
                        ? userMap.get(selectedPos.employeeId)?.fullNameAr
                        : userMap.get(selectedPos.employeeId)?.fullNameEn}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-normal text-slate-600">
                      {locale === 'ar'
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
                    <span className={selectedPos.isSevereWeather ? 'font-semibold text-[#B91C1C]' : ''}>
                      {selectedPos.lastWeatherTempC}°C ·{' '}
                      {locale === 'ar'
                        ? selectedPos.lastWeatherConditionAr
                        : selectedPos.lastWeatherConditionEn}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right/End Roster Panel */}
        <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-4">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {locale === 'ar' ? 'القوة الميدانية المتصلة' : 'Active Field Roster'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
              {filteredPositions.length}{' '}
              {locale === 'ar' ? 'موظفًا ضمن النطاق المرئي' : 'staff within RBAC scope'}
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
                          {locale === 'ar' ? user?.fullNameAr : user?.fullNameEn}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {locale === 'ar' ? cat?.nameAr : cat?.nameEn}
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
                        {locale === 'ar' ? mission.titleAr : mission.titleEn}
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
        </div>
      </div>
    </div>
  );
}
