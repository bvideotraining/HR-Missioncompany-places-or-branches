import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CloudRain,
  CloudSun,
  Crosshair,
  Droplets,
  LogOut,
  MapPin,
  ShieldAlert,
  Thermometer,
  WifiOff,
  Wind,
} from 'lucide-react';
import type {
  AppLocale,
  AttendanceEvent,
  CairoSitePreset,
  MissionRecord,
  UserRecord,
  WeatherSnapshot,
  WorkerCategoryPolicy,
} from '../types';
import { generateUuid } from '../api';
import { recordAttendanceEvent } from '../firestoreRepo';
import {
  DEFAULT_CAIRO_COORDS,
  EGYPT_BOUNDS,
  isInsideEgypt,
  resolveEgyptPlaceLabel,
} from '../egyptGeo';
import { formatDateTime, t } from '../i18n';

interface CheckInWeatherViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  missions: MissionRecord[];
  attendance: AttendanceEvent[];
  sites: CairoSitePreset[];
  onRefresh: () => void | Promise<void>;
}

export function CheckInWeatherView({
  locale,
  authUid,
  actor,
  users,
  categories,
  missions,
  attendance,
  onRefresh,
}: CheckInWeatherViewProps) {
  const copy = t(locale);

  const selectableEmployees = useMemo(() => {
    if (actor.role === 'EMPLOYEE') return [actor];
    return users.filter((u) => u.status === 'ACTIVE');
  }, [actor, users]);

  const [selectedUserId, setSelectedUserId] = useState<string>(selectableEmployees[0]?.id ?? actor.id);
  const [selectedMissionId, setSelectedMissionId] = useState<string>('');
  const [lat, setLat] = useState<number>(DEFAULT_CAIRO_COORDS.lat);
  const [lng, setLng] = useState<number>(DEFAULT_CAIRO_COORDS.lng);
  const [accuracyM, setAccuracyM] = useState<number>(9.4);
  const [gpsStatus, setGpsStatus] = useState<'locating' | 'locked' | 'fallback'>('locating');
  const [notes, setNotes] = useState<string>('');
  const [photoName, setPhotoName] = useState<string>('');
  const [offlineQueued, setOfflineQueued] = useState<boolean>(false);
  const [mockFlag, setMockFlag] = useState<boolean>(false);
  const [severeDemo, setSevereDemo] = useState<'' | 'heat' | 'wind' | 'rain'>('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateUuid());

  const [previewWeather, setPreviewWeather] = useState<WeatherSnapshot | null>(null);
  const [loadingWeather, setLoadingWeather] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'error' | 'warning';
    message: string;
    event?: AttendanceEvent;
  } | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const accuracyCircleRef = useRef<L.Circle | null>(null);

  useEffect(() => {
    if (!selectableEmployees.some((u) => u.id === selectedUserId)) {
      setSelectedUserId(selectableEmployees[0]?.id ?? actor.id);
    }
  }, [selectableEmployees, selectedUserId, actor.id]);

  const selectedEmployee = useMemo(
    () => selectableEmployees.find((u) => u.id === selectedUserId) ?? actor,
    [selectableEmployees, selectedUserId, actor]
  );

  const empCategory = useMemo(
    () => categories.find((c) => c.code === selectedEmployee.workerCategory),
    [categories, selectedEmployee]
  );

  const empMissions = useMemo(
    () => missions.filter((m) => m.employeeId === selectedEmployee.id && m.status !== 'COMPLETED'),
    [missions, selectedEmployee.id]
  );

  const latestCheckIn = useMemo(
    () =>
      attendance.find(
        (a) => a.userId === selectedEmployee.id && a.eventType === 'CHECK_IN'
      ) ?? null,
    [attendance, selectedEmployee.id]
  );

  const insideEgypt = isInsideEgypt(lat, lng);
  const placeLabel = useMemo(() => resolveEgyptPlaceLabel(lat, lng), [lat, lng]);

  const fetchLivePreview = useCallback(
    async (targetLat: number, targetLng: number) => {
      setLoadingWeather(true);
      try {
        const res = await fetch(`/v1/weather/live?lat=${targetLat}&lng=${targetLng}`);
        if (res.ok) {
          const json = (await res.json()) as { weather: WeatherSnapshot };
          setPreviewWeather(json.weather);
        }
      } catch {
        // Fallback preview kept if weather proxy is temporarily unreachable
      } finally {
        setLoadingWeather(false);
      }
    },
    []
  );

  const locateCurrentEmployee = useCallback(
    (showNotice = false) => {
      if (!navigator.geolocation) {
        setGpsStatus('fallback');
        fetchLivePreview(DEFAULT_CAIRO_COORDS.lat, DEFAULT_CAIRO_COORDS.lng);
        if (showNotice) {
          setFeedback({
            kind: 'warning',
            message:
              locale === 'ar'
                ? 'المتصفح لا يدعم تحديد الموقع المباشر؛ تم ضبط الخريطة على القاهرة.'
                : 'Browser geolocation is unavailable; centered on Cairo.',
          });
        }
        return;
      }
      setGpsStatus('locating');
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const newLat = Number(pos.coords.latitude.toFixed(5));
          const newLng = Number(pos.coords.longitude.toFixed(5));
          setLat(newLat);
          setLng(newLng);
          setAccuracyM(Number((pos.coords.accuracy || 12).toFixed(1)));
          setGpsStatus('locked');
          fetchLivePreview(newLat, newLng);
        },
        () => {
          setGpsStatus('fallback');
          fetchLivePreview(DEFAULT_CAIRO_COORDS.lat, DEFAULT_CAIRO_COORDS.lng);
          if (showNotice) {
            setFeedback({
              kind: 'warning',
              message:
                locale === 'ar'
                  ? 'تعذر قراءة موقع الجهاز؛ يمكنك النقر مباشرة على أي مكان في خريطة مصر.'
                  : 'Could not read device GPS; click anywhere on the map to set location.',
            });
          }
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
      );
    },
    [fetchLivePreview, locale]
  );

  // Automatically locate current employee on mount
  useEffect(() => {
    locateCurrentEmployee(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initialize interactive Leaflet mini-map centered on current employee location
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [lat, lng],
      zoom: 12,
      zoomControl: true,
    });

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19,
      }
    ).addTo(map);

    // Subtle Egypt country boundary guide
    L.rectangle(
      [
        [EGYPT_BOUNDS.minLat, EGYPT_BOUNDS.minLng],
        [EGYPT_BOUNDS.maxLat, EGYPT_BOUNDS.maxLng],
      ],
      {
        color: '#0F4C81',
        weight: 1.5,
        dashArray: '6, 6',
        fill: false,
        opacity: 0.45,
      }
    ).addTo(map);

    accuracyCircleRef.current = L.circle([lat, lng], {
      radius: Math.max(accuracyM, 30),
      color: '#0F4C81',
      weight: 1,
      fillColor: '#0F4C81',
      fillOpacity: 0.12,
    }).addTo(map);

    markerRef.current = L.circleMarker([lat, lng], {
      radius: 8,
      color: '#FFFFFF',
      weight: 2.5,
      fillColor: '#0F4C81',
      fillOpacity: 1,
    }).addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      const clickedLat = Number(e.latlng.lat.toFixed(5));
      const clickedLng = Number(e.latlng.lng.toFixed(5));
      setLat(clickedLat);
      setLng(clickedLng);
      setGpsStatus('locked');
      fetchLivePreview(clickedLat, clickedLng);
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      accuracyCircleRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatically pan/update marker whenever current employee coordinates change
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    const circle = accuracyCircleRef.current;
    if (!map || !marker || !circle) return;

    const color = insideEgypt ? '#0F4C81' : '#B91C1C';
    marker.setLatLng([lat, lng]);
    marker.setStyle({ fillColor: color });
    circle.setLatLng([lat, lng]);
    circle.setRadius(Math.max(accuracyM, 30));
    circle.setStyle({ color, fillColor: color });
    map.flyTo([lat, lng], Math.max(map.getZoom(), 11), { duration: 0.45 });
  }, [lat, lng, accuracyM, insideEgypt]);

  const handleCheckIn = async (reuseKey = false) => {
    if (!insideEgypt) {
      setFeedback({
        kind: 'error',
        message:
          locale === 'ar'
            ? 'يجب أن يكون تسجيل الحضور داخل حدود جمهورية مصر العربية فقط.'
            : 'Check-in is only allowed within Egypt.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const baseWeather: WeatherSnapshot = previewWeather ?? {
        id: `ws-${Date.now()}`,
        gridKey: `${lat.toFixed(2)}:${lng.toFixed(2)}`,
        lat,
        lng,
        availability: 'UNAVAILABLE',
        provider: 'open_meteo',
        conditionCode: 'CLEAR',
        conditionAr: 'صافي',
        conditionEn: 'Clear',
        temperatureC: 22,
        feelsLikeC: 22,
        humidityPct: 45,
        windSpeedKmh: 12,
        precipitationMm: 0,
        isSevereAlert: false,
        cacheHit: false,
        fetchedAt: new Date().toISOString(),
      };
      const weather: WeatherSnapshot = severeDemo
        ? {
            ...baseWeather,
            isSevereAlert: true,
            conditionCode: severeDemo === 'heat' ? 'EXTREME_HEAT' : severeDemo === 'wind' ? 'HIGH_WIND' : 'HEAVY_RAIN',
            conditionAr: severeDemo === 'heat' ? 'موجة حر شديدة' : severeDemo === 'wind' ? 'رياح عاصفة قوية' : 'أمطار غزيرة',
            conditionEn: severeDemo === 'heat' ? 'Extreme Heat' : severeDemo === 'wind' ? 'Strong Gale Wind' : 'Heavy Rain',
            temperatureC: severeDemo === 'heat' ? 43.2 : baseWeather.temperatureC,
            windSpeedKmh: severeDemo === 'wind' ? 56.4 : baseWeather.windSpeedKmh,
            precipitationMm: severeDemo === 'rain' ? 18.5 : baseWeather.precipitationMm,
          }
        : baseWeather;

      const created = await recordAttendanceEvent(authUid, actor, selectedEmployee, {
        eventType: 'CHECK_IN',
        missionId: selectedMissionId || null,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather,
        isMockLocation: mockFlag,
        photoProofName: photoName.trim() || null,
        notes: offlineQueued ? `${notes} (offline-queued)`.trim() : notes,
      });

      setPreviewWeather(created.weather);
      if (!reuseKey) {
        setIdempotencyKey(generateUuid());
      }
      setFeedback({
        kind: created.syncState === 'FLAGGED' ? 'warning' : 'success',
        message:
          locale === 'ar'
            ? `تم تسجيل الحضور داخل مصر (${created.addressLabelAr}) وحفظه في قاعدة البيانات.`
            : `Check-in recorded in Egypt (${created.addressLabelEn}) and saved to the database.`,
        event: created,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Check-in failed.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckOut = async () => {
    if (!latestCheckIn) return;
    if (!insideEgypt) {
      setFeedback({
        kind: 'error',
        message:
          locale === 'ar'
            ? 'يجب أن يكون تسجيل الانصراف داخل حدود جمهورية مصر العربية فقط.'
            : 'Check-out is only allowed within Egypt.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const shiftMinutes = Math.max(
        1,
        Math.round((Date.now() - new Date(latestCheckIn.recordedAtServer).getTime()) / 60_000)
      );
      const weather: WeatherSnapshot = previewWeather ?? latestCheckIn.weather;
      const created = await recordAttendanceEvent(authUid, actor, selectedEmployee, {
        eventType: 'CHECK_OUT',
        missionId: latestCheckIn.missionId,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather,
        isMockLocation: false,
        photoProofName: null,
        notes: notes || (locale === 'ar' ? 'انتهاء الوردية الميدانية' : 'End of field shift'),
        shiftDurationMinutes: shiftMinutes,
      });
      setPreviewWeather(created.weather);
      setFeedback({
        kind: 'success',
        message:
          locale === 'ar'
            ? `تم تسجيل الانصراف داخل مصر (${created.shiftDurationMinutes ?? 0} دقيقة).`
            : `Check-out recorded in Egypt (${created.shiftDurationMinutes ?? 0} min shift).`,
        event: created,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ kind: 'error', message: err instanceof Error ? err.message : 'Check-out failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left/Start: Check-In / Check-Out Action Console */}
      <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {locale === 'ar'
                ? 'تسجيل الحضور والانصراف (داخل مصر)'
                : 'Off-Site Check-In / Check-Out (Egypt)'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {locale === 'ar'
                ? 'يُقبل التسجيل من أي موقع داخل جمهورية مصر العربية دون قيود نطاق محدد، مع تحديد موقع الموظف تلقائيًا.'
                : 'Accepted anywhere within Egypt with no fixed-site range restriction. Map centers automatically on current location.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => locateCurrentEmployee(true)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0F4C81] transition-colors hover:bg-[#EDF4FA]"
          >
            <Crosshair className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'تحديد موقعي الحالي' : 'Locate Me'}
          </button>
        </div>

        {/* Automatic Employee Location Map */}
        <div className="overflow-hidden rounded-xl border border-slate-200">
          <div ref={mapContainerRef} className="h-[250px] w-full" />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs">
            <div className="flex items-center gap-2">
              <span className={insideEgypt ? 'font-semibold text-[#15803D]' : 'font-semibold text-[#B91C1C]'}>
                {insideEgypt ? copy.withinGeofence : copy.outsideGeofence}
              </span>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-700">
                {locale === 'ar' ? placeLabel.ar : placeLabel.en}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-500 tabular-nums">
              {gpsStatus === 'locating'
                ? locale === 'ar'
                  ? 'جاري تحديد الموقع...'
                  : 'Locating GPS...'
                : `${lat.toFixed(4)}, ${lng.toFixed(4)}`}
            </div>
          </div>
        </div>

        {!insideEgypt && (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-[#B91C1C]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {locale === 'ar'
                ? 'الموقع المحدد خارج حدود مصر. يرجى التحرك أو النقر على الخريطة داخل مصر.'
                : 'Selected coordinates are outside Egypt. Move or click inside Egypt on the map.'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              {locale === 'ar' ? 'الموظف' : 'Employee'}
            </label>
            <select
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            >
              {selectableEmployees.map((u) => (
                <option key={u.id} value={u.id}>
                  {locale === 'ar' ? u.fullNameAr : u.fullNameEn} ({u.employeeCode})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              {locale === 'ar' ? 'المهمة المرتبطة (اختياري)' : 'Linked Mission (Optional)'}
            </label>
            <select
              value={selectedMissionId}
              onChange={(e) => setSelectedMissionId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            >
              <option value="">{locale === 'ar' ? 'بدون مهمة محددة' : 'General off-site shift'}</option>
              {empMissions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.referenceCode} — {locale === 'ar' ? m.titleAr : m.titleEn}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-500">Latitude</label>
            <input
              type="number"
              step="0.0001"
              value={lat}
              onChange={(e) => setLat(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-500">Longitude</label>
            <input
              type="number"
              step="0.0001"
              value={lng}
              onChange={(e) => setLng(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-500">
              {copy.accuracy} ({copy.meters})
            </label>
            <input
              type="number"
              step="0.1"
              value={accuracyM}
              onChange={(e) => setAccuracyM(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Camera className="h-3.5 w-3.5 text-slate-400" />
              {locale === 'ar' ? 'مرجع صورة الإثبات (اختياري)' : 'Photo Proof Key (Optional)'}
            </label>
            <input
              type="text"
              value={photoName}
              onChange={(e) => setPhotoName(e.target.value)}
              placeholder="checkin_proof.jpg"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0F4C81] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              {copy.idempotencyKey}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={idempotencyKey}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-600"
              />
              <button
                type="button"
                onClick={() => setIdempotencyKey(generateUuid())}
                className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {locale === 'ar' ? 'جديد' : 'New'}
              </button>
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-700">
            {locale === 'ar' ? 'ملاحظات الموقع' : 'Site Notes'}
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={
              locale === 'ar'
                ? 'مثال: بداية الوردية الميدانية'
                : 'e.g. Field shift started'
            }
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0F4C81] focus:outline-none"
          />
        </div>

        {/* Anti-spoofing, offline queue & severe weather test switches */}
        <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={offlineQueued}
              onChange={(e) => setOfflineQueued(e.target.checked)}
              className="rounded border-slate-300 text-[#0F4C81]"
            />
            <WifiOff className="h-3.5 w-3.5 text-slate-400" />
            <span>{locale === 'ar' ? 'محاكاة وضع عدم الاتصال' : 'Simulate Offline Queue'}</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={mockFlag}
              onChange={(e) => setMockFlag(e.target.checked)}
              className="rounded border-slate-300 text-[#B91C1C]"
            />
            <ShieldAlert className="h-3.5 w-3.5 text-[#B91C1C]" />
            <span>{locale === 'ar' ? 'اختبار موقع وهمي' : 'Test Mock GPS Flag'}</span>
          </label>

          <select
            value={severeDemo}
            onChange={(e) => setSevereDemo(e.target.value as '' | 'heat' | 'wind' | 'rain')}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#0F4C81] focus:outline-none"
          >
            <option value="">{locale === 'ar' ? 'الطقس الحي من Open-Meteo' : 'Live Open-Meteo Weather'}</option>
            <option value="heat">{locale === 'ar' ? 'محاكاة موجة حر (43.6°م)' : 'Test Extreme Heat (43.6°C)'}</option>
            <option value="wind">{locale === 'ar' ? 'محاكاة رياح عاصفة (52.8 كم/س)' : 'Test Gale Wind (52.8 km/h)'}</option>
            <option value="rain">{locale === 'ar' ? 'محاكاة أمطار غزيرة (13.8 مم)' : 'Test Heavy Rain (13.8 mm)'}</option>
          </select>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            disabled={submitting || !insideEgypt}
            onClick={() => handleCheckIn(false)}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#0F4C81] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-50"
          >
            <MapPin className="h-4 w-4" />
            {locale === 'ar' ? 'تسجيل حضور مع الطقس' : 'Record Check-In'}
          </button>

          <button
            type="button"
            disabled={submitting || !insideEgypt}
            onClick={() => handleCheckIn(true)}
            className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            {locale === 'ar' ? 'اختبار تكرار المفتاح (409)' : 'Test Duplicate Key (409)'}
          </button>

          {latestCheckIn && (
            <button
              type="button"
              disabled={submitting || !insideEgypt}
              onClick={handleCheckOut}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <LogOut className="h-4 w-4" />
              {locale === 'ar' ? 'تسجيل انصراف' : 'Check Out'}
            </button>
          )}
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-xs ${
              feedback.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : feedback.kind === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#15803D]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" />
            )}
            <div className="space-y-1">
              <div className="font-medium">{feedback.message}</div>
              {feedback.event && (
                <div className="font-mono text-[11px] opacity-80 tabular-nums">
                  {copy.withinGeofence} · {feedback.event.weather.temperatureC}°C · {feedback.event.timezone}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right/End: Authoritative Open-Meteo Weather Snapshot Panel */}
      <div className="space-y-4 lg:col-span-5">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {locale === 'ar'
                  ? 'لقطة الطقس الموثوقة (Open-Meteo)'
                  : 'Server Weather Snapshot (Open-Meteo)'}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {locale === 'ar'
                  ? 'كاش مكاني ~2.2 كم لمدة 15 دقيقة لمنع التلاعب.'
                  : 'Cached per ~2.2 km grid cell (15-min TTL) server-side.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => fetchLivePreview(lat, lng)}
              className="whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {copy.refresh}
            </button>
          </div>

          {loadingWeather && !previewWeather ? (
            <div className="mt-6 h-32 animate-pulse rounded-lg bg-slate-100" />
          ) : previewWeather ? (
            <div className="mt-5 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-4xl font-semibold tracking-tight text-slate-900 tabular-nums">
                    {previewWeather.temperatureC}°C
                  </div>
                  <div className="mt-1 text-sm font-medium text-slate-700">
                    {locale === 'ar' ? previewWeather.conditionAr : previewWeather.conditionEn}
                  </div>
                </div>
                {previewWeather.isSevereAlert ? (
                  <AlertTriangle className="h-10 w-10 text-[#B91C1C]" />
                ) : (
                  <CloudSun className="h-10 w-10 text-[#0F4C81]" />
                )}
              </div>

              {previewWeather.isSevereAlert && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-[#B91C1C]">
                  {locale === 'ar'
                    ? 'تنبيه طقس قاسٍ: سيتم إرسال إشعار فوري للمدير المباشر باللغة المفضلة.'
                    : 'Severe weather threshold breached: localized FCM alert emitted to direct manager.'}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs">
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="flex items-center gap-1.5 text-slate-500">
                    <Thermometer className="h-3.5 w-3.5" />
                    {copy.feelsLike}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {previewWeather.feelsLikeC}°C
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="flex items-center gap-1.5 text-slate-500">
                    <Droplets className="h-3.5 w-3.5" />
                    {copy.humidity}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {previewWeather.humidityPct}%
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="flex items-center gap-1.5 text-slate-500">
                    <Wind className="h-3.5 w-3.5" />
                    {copy.wind}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {previewWeather.windSpeedKmh} {copy.kmh}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="flex items-center gap-1.5 text-slate-500">
                    <CloudRain className="h-3.5 w-3.5" />
                    {copy.precipitation}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {previewWeather.precipitationMm} mm
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-500 tabular-nums">
                <div className="flex justify-between">
                  <span>{copy.gridCell}</span>
                  <span className="font-mono text-slate-700">{previewWeather.gridKey}</span>
                </div>
                <div className="flex justify-between">
                  <span>{locale === 'ar' ? 'المصدر / الحالة' : 'Availability'}</span>
                  <span className="font-mono text-slate-700">
                    {previewWeather.availability} · {previewWeather.cacheHit ? 'CACHE HIT' : 'FRESH'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>{copy.serverTime}</span>
                  <span className="font-mono text-slate-700">
                    {formatDateTime(previewWeather.fetchedAt, locale)}
                  </span>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Active category policy summary */}
        {empCategory && (
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h4 className="text-xs font-semibold text-slate-900">
              {locale === 'ar' ? 'سياسة فئة العامل النشطة' : 'Active Worker Category Policy'}
            </h4>
            <p className="mt-1 text-sm font-medium text-[#0F4C81]">
              {locale === 'ar' ? empCategory.nameAr : empCategory.nameEn}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {locale === 'ar' ? empCategory.descriptionAr : empCategory.descriptionEn}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
              <span>
                {locale === 'ar' ? 'نبض الحركة:' : 'Moving:'} {empCategory.movingPingIntervalSec}s
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {locale === 'ar' ? 'ثابت:' : 'Idle:'} {empCategory.stationaryPingIntervalSec}s
              </span>
              <span aria-hidden="true">·</span>
              <span>{locale === 'ar' ? 'النطاق: مصر بالكامل' : 'Scope: Anywhere in Egypt'}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
