import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudRain,
  CloudSun,
  Crosshair,
  Droplets,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Thermometer,
  Trash2,
  Upload,
  WifiOff,
  Wind,
  X,
} from 'lucide-react';
import type {
  AppLocale,
  AttendanceAnomalyFlag,
  AttendanceEvent,
  AttendanceVerificationSource,
  CairoSitePreset,
  MissionRecord,
  ShiftScheduleRecord,
  UserRecord,
  WeatherSnapshot,
  WorkerCategoryPolicy,
} from '../types';
import { generateUuid } from '../api';
import { auth } from '../firebase';
import { recordAttendanceEvent } from '../firestoreRepo';
import { compressPhotoProofFile, type CompressedPhotoProof } from '../photoProof';
import {
  classifyCameraError,
  detectVideoCameras,
  openCameraStreamWithFallback,
  readCameraPrefs,
  writeCameraPrefs,
  type DeviceCameraInfo,
} from '../deviceCamera';
import {
  enqueueAttendanceItem,
  isLikelyNetworkError,
} from '../offlineQueue';
import {
  evaluateShiftCompliance,
  formatShiftStatusLabel,
  resolveShiftForEmployee,
} from '../shiftCompliance';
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
  shiftSchedules: ShiftScheduleRecord[];
  missions: MissionRecord[];
  attendance: AttendanceEvent[];
  sites: CairoSitePreset[];
  onRefresh: () => void | Promise<void>;
  onOpenSettings?: () => void;
}

export function CheckInWeatherView({
  locale,
  authUid,
  actor,
  users,
  categories,
  shiftSchedules,
  missions,
  attendance,
  onRefresh,
  onOpenSettings,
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
  const isSuperAdmin = actor.role === 'SUPER_ADMIN';
  const [notes, setNotes] = useState<string>('');
  const [photoProof, setPhotoProof] = useState<CompressedPhotoProof | null>(null);
  const [compressingPhoto, setCompressingPhoto] = useState<boolean>(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cameraOnly, setCameraOnly] = useState<boolean>(() => readCameraPrefs().cameraOnly);
  const [cameraModalOpen, setCameraModalOpen] = useState<boolean>(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>(
    () => readCameraPrefs().preferredFacing
  );
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(
    () => readCameraPrefs().preferredDeviceId
  );
  const [detectedCameras, setDetectedCameras] = useState<DeviceCameraInfo[]>([]);
  const [activeCameraLabel, setActiveCameraLabel] = useState<string | null>(null);
  const [cameraStatus, setCameraStatus] = useState<'starting' | 'ready' | 'error'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [sandboxOpen, setSandboxOpen] = useState<boolean>(false);
  const [offlineQueued, setOfflineQueued] = useState<boolean>(false);
  const [mockFlag, setMockFlag] = useState<boolean>(false);
  const [severeDemo, setSevereDemo] = useState<'' | 'heat' | 'wind' | 'rain'>('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateUuid());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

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

  const assignedShift = useMemo(
    () => resolveShiftForEmployee(selectedEmployee, shiftSchedules),
    [selectedEmployee, shiftSchedules]
  );

  const liveShiftPreview = useMemo(
    () =>
      evaluateShiftCompliance(
        selectedEmployee,
        shiftSchedules,
        latestCheckIn ? 'CHECK_OUT' : 'CHECK_IN',
        new Date().toISOString()
      ),
    [selectedEmployee, shiftSchedules, latestCheckIn]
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

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoError(null);
    setCompressingPhoto(true);
    try {
      const compressed = await compressPhotoProofFile(file);
      setPhotoProof(compressed);
    } catch (err) {
      setPhotoError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر تجهيز الصورة.'
            : 'Failed to process photo.'
      );
    } finally {
      setCompressingPhoto(false);
    }
  };

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleCloseCamera = useCallback(() => {
    stopCameraStream();
    setCameraModalOpen(false);
    setCameraError(null);
  }, [stopCameraStream]);

  // Start / restart live camera stream with progressive fallback whenever modal, lens, or selected camera changes
  useEffect(() => {
    if (!cameraModalOpen) return;
    let cancelled = false;
    setCameraStatus('starting');
    setCameraError(null);
    setActiveCameraLabel(null);

    stopCameraStream();
    openCameraStreamWithFallback({
      deviceId: selectedCameraId,
      facingMode: cameraFacing,
      locale,
    })
      .then(async ({ stream, activeLabel }) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        if (!cancelled) {
          setActiveCameraLabel(activeLabel);
          setCameraStatus('ready');
          // Silently refresh available camera list so the quick switcher reflects connected hardware
          detectVideoCameras(locale, false)
            .then((res) => {
              if (!cancelled && res.cameras.length > 0) {
                setDetectedCameras(res.cameras);
              }
            })
            .catch(() => undefined);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setCameraStatus('error');
        const diag = classifyCameraError(err, locale);
        setCameraError(diag.message);
      });

    return () => {
      cancelled = true;
      stopCameraStream();
    };
  }, [cameraModalOpen, cameraFacing, selectedCameraId, locale, stopCameraStream]);

  // Extra safety cleanup on component unmount
  useEffect(() => {
    return () => stopCameraStream();
  }, [stopCameraStream]);

  const handleToggleCameraOnly = (next: boolean) => {
    setCameraOnly(next);
    writeCameraPrefs({ cameraOnly: next });
  };

  const handleOpenCameraSettings = () => {
    handleCloseCamera();
    onOpenSettings?.();
  };

  const handleCaptureSnapshot = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;
    setPhotoError(null);
    setCompressingPhoto(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Unable to initialize canvas.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
      );
      if (!blob) throw new Error('Failed to capture camera frame.');

      const fileName = `camera_proof_${Date.now()}.jpg`;
      const capturedFile = new File([blob], fileName, { type: 'image/jpeg' });
      const compressed = await compressPhotoProofFile(capturedFile);
      setPhotoProof(compressed);
      handleCloseCamera();
    } catch (err) {
      setPhotoError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر التقاط الصورة من الكاميرا.'
            : 'Failed to capture camera snapshot.'
      );
    } finally {
      setCompressingPhoto(false);
    }
  };

  const verifyWithServer = async (params: {
    targetLat: number;
    targetLng: number;
    targetAccuracyM: number;
    capturedAtClient: string;
    isMock: boolean;
    previousEvent: AttendanceEvent | null;
  }): Promise<{
    serverRecordedAt: string;
    verificationSource: AttendanceVerificationSource;
    clockSkewSec: number | null;
    anomalyFlags: AttendanceAnomalyFlag[];
    weather: WeatherSnapshot;
  }> => {
    const fallbackWeather: WeatherSnapshot = previewWeather ?? {
      id: `ws-unavail-${Date.now()}`,
      gridKey: `${params.targetLat.toFixed(2)}:${params.targetLng.toFixed(2)}`,
      lat: params.targetLat,
      lng: params.targetLng,
      availability: 'UNAVAILABLE',
      provider: 'open_meteo',
      conditionCode: 'UNAVAILABLE',
      conditionAr: 'الطقس غير متاح',
      conditionEn: 'Weather Unavailable',
      temperatureC: 0,
      feelsLikeC: 0,
      humidityPct: 0,
      windSpeedKmh: 0,
      precipitationMm: 0,
      isSevereAlert: false,
      cacheHit: false,
      fetchedAt: params.capturedAtClient,
    };

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('No ID token');
      }
      const res = await fetch('/v1/attendance/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          lat: params.targetLat,
          lng: params.targetLng,
          accuracyM: params.targetAccuracyM,
          capturedAtClient: params.capturedAtClient,
          isMockLocation: params.isMock,
          previousLat: params.previousEvent?.lat,
          previousLng: params.previousEvent?.lng,
          previousRecordedAt: params.previousEvent?.recordedAtServer,
        }),
      });
      if (!res.ok) {
        throw new Error(`Verify HTTP ${res.status}`);
      }
      const verified = (await res.json()) as {
        serverRecordedAt: string;
        verificationSource: AttendanceVerificationSource;
        clockSkewSec: number | null;
        anomalyFlags: AttendanceAnomalyFlag[];
        weather: WeatherSnapshot;
      };
      return verified;
    } catch {
      const flags: AttendanceAnomalyFlag[] = [];
      if (params.isMock) flags.push('MOCK_LOCATION');
      if (params.targetAccuracyM > 150) flags.push('LOW_GPS_ACCURACY');
      if (fallbackWeather.availability === 'UNAVAILABLE') flags.push('WEATHER_UNVERIFIED');
      return {
        serverRecordedAt: params.capturedAtClient,
        verificationSource: 'CLIENT_FALLBACK',
        clockSkewSec: null,
        anomalyFlags: flags,
        weather: fallbackWeather,
      };
    }
  };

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

    if (empCategory?.requirePhotoProof && !photoProof) {
      setFeedback({
        kind: 'error',
        message:
          locale === 'ar'
            ? 'تتطلب فئة هذا الموظف التقاط صورة إثبات حقيقية قبل تسجيل الحضور.'
            : 'A real proof photo is required for this worker category before check-in.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    const capturedAtClient = new Date().toISOString();
    const effectiveMock = isSuperAdmin ? mockFlag : false;
    const effectiveSevereDemo = isSuperAdmin ? severeDemo : '';
    const forceOffline = isSuperAdmin && offlineQueued;
    const isBrowserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    const shiftEval = evaluateShiftCompliance(
      selectedEmployee,
      shiftSchedules,
      'CHECK_IN',
      capturedAtClient
    );

    const fallbackWeather: WeatherSnapshot = previewWeather ?? {
      id: `ws-unavail-${Date.now()}`,
      gridKey: `${lat.toFixed(2)}:${lng.toFixed(2)}`,
      lat,
      lng,
      availability: 'UNAVAILABLE',
      provider: 'open_meteo',
      conditionCode: 'UNAVAILABLE',
      conditionAr: 'الطقس غير متاح',
      conditionEn: 'Weather Unavailable',
      temperatureC: 0,
      feelsLikeC: 0,
      humidityPct: 0,
      windSpeedKmh: 0,
      precipitationMm: 0,
      isSevereAlert: false,
      cacheHit: false,
      fetchedAt: capturedAtClient,
    };

    const queueLocally = async (weatherSnap: WeatherSnapshot) => {
      const queued = await enqueueAttendanceItem({
        queueId: `q-${generateUuid()}`,
        idempotencyKey,
        authUid,
        actorId: actor.id,
        subjectId: selectedEmployee.id,
        subjectNameAr: selectedEmployee.fullNameAr,
        subjectNameEn: selectedEmployee.fullNameEn,
        eventType: 'CHECK_IN',
        missionId: selectedMissionId || null,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather: weatherSnap,
        isMockLocation: effectiveMock,
        photoProofName: photoProof?.fileName ?? null,
        photoProof: photoProof
          ? {
              fileName: photoProof.fileName,
              mimeType: photoProof.mimeType,
              dataUrl: photoProof.dataUrl,
              byteSize: photoProof.byteSize,
            }
          : null,
        capturedAtClient,
        notes: notes || (locale === 'ar' ? 'تم الحفظ محليًا دون اتصال' : 'Queued offline'),
        shiftId: shiftEval.shiftId,
        shiftCode: shiftEval.shiftCode,
        shiftStatus: shiftEval.shiftStatus,
        lateMinutes: shiftEval.lateMinutes || null,
        anomalyFlags: effectiveMock ? ['MOCK_LOCATION'] : ['WEATHER_UNVERIFIED'],
        queuedAt: new Date().toISOString(),
        attempts: 0,
      });
      setPhotoProof(null);
      if (!reuseKey) setIdempotencyKey(generateUuid());
      setFeedback({
        kind: 'warning',
        message:
          locale === 'ar'
            ? `تم حفظ تسجيل الحضور محليًا (${queued.addressLabelAr}) وستتم مزامنته تلقائيًا عند عودة الاتصال · ${formatShiftStatusLabel(shiftEval.shiftStatus, locale, shiftEval)}.`
            : `Check-in saved to offline queue (${queued.addressLabelEn}) and will sync automatically when back online · ${formatShiftStatusLabel(shiftEval.shiftStatus, locale, shiftEval)}.`,
      });
    };

    try {
      if (forceOffline || isBrowserOffline) {
        await queueLocally(fallbackWeather);
        return;
      }

      const verified = await verifyWithServer({
        targetLat: lat,
        targetLng: lng,
        targetAccuracyM: accuracyM,
        capturedAtClient,
        isMock: effectiveMock,
        previousEvent: latestCheckIn,
      });

      const weather: WeatherSnapshot = effectiveSevereDemo
        ? {
            ...verified.weather,
            isSevereAlert: true,
            conditionCode:
              effectiveSevereDemo === 'heat'
                ? 'EXTREME_HEAT'
                : effectiveSevereDemo === 'wind'
                  ? 'HIGH_WIND'
                  : 'HEAVY_RAIN',
            conditionAr:
              effectiveSevereDemo === 'heat'
                ? 'موجة حر شديدة'
                : effectiveSevereDemo === 'wind'
                  ? 'رياح عاصفة قوية'
                  : 'أمطار غزيرة',
            conditionEn:
              effectiveSevereDemo === 'heat'
                ? 'Extreme Heat'
                : effectiveSevereDemo === 'wind'
                  ? 'Strong Gale Wind'
                  : 'Heavy Rain',
            temperatureC: effectiveSevereDemo === 'heat' ? 43.2 : verified.weather.temperatureC,
            windSpeedKmh: effectiveSevereDemo === 'wind' ? 56.4 : verified.weather.windSpeedKmh,
            precipitationMm: effectiveSevereDemo === 'rain' ? 18.5 : verified.weather.precipitationMm,
          }
        : verified.weather;

      const serverShiftEval = evaluateShiftCompliance(
        selectedEmployee,
        shiftSchedules,
        'CHECK_IN',
        verified.serverRecordedAt
      );

      const created = await recordAttendanceEvent(authUid, actor, selectedEmployee, {
        eventType: 'CHECK_IN',
        missionId: selectedMissionId || null,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather,
        isMockLocation: effectiveMock,
        photoProofName: photoProof?.fileName ?? null,
        photoProof: photoProof
          ? {
              fileName: photoProof.fileName,
              mimeType: photoProof.mimeType,
              dataUrl: photoProof.dataUrl,
              byteSize: photoProof.byteSize,
            }
          : null,
        capturedAtClient,
        recordedAtServer: verified.serverRecordedAt,
        verificationSource: verified.verificationSource,
        clockSkewSec: verified.clockSkewSec,
        anomalyFlags: verified.anomalyFlags,
        shiftId: serverShiftEval.shiftId,
        shiftCode: serverShiftEval.shiftCode,
        shiftStatus: serverShiftEval.shiftStatus,
        lateMinutes: serverShiftEval.lateMinutes || null,
        idempotencyKey,
        notes,
      });

      setPreviewWeather(created.weather);
      setPhotoProof(null);
      if (!reuseKey) {
        setIdempotencyKey(generateUuid());
      }
      const shiftLabel = formatShiftStatusLabel(created.shiftStatus, locale, created);
      setFeedback({
        kind:
          created.syncState === 'FLAGGED' || created.shiftStatus === 'LATE'
            ? 'warning'
            : 'success',
        message:
          locale === 'ar'
            ? `تم تسجيل الحضور داخل مصر (${created.addressLabelAr}) · ${shiftLabel}${
                created.verificationSource === 'SERVER_VERIFIED' ? ' · موثّق من الخادم' : ''
              }.`
            : `Check-in recorded in Egypt (${created.addressLabelEn}) · ${shiftLabel}${
                created.verificationSource === 'SERVER_VERIFIED' ? ' · server-verified' : ''
              }.`,
        event: created,
      });
      await onRefresh();
    } catch (err) {
      if (isLikelyNetworkError(err)) {
        await queueLocally(fallbackWeather);
        return;
      }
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
    const capturedAtClient = new Date().toISOString();
    const forceOffline = isSuperAdmin && offlineQueued;
    const isBrowserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    const checkoutShiftEval = evaluateShiftCompliance(
      selectedEmployee,
      shiftSchedules,
      'CHECK_OUT',
      capturedAtClient
    );
    const estMinutes = Math.max(
      1,
      Math.round(
        (Date.parse(capturedAtClient) - Date.parse(latestCheckIn.recordedAtServer)) / 60_000
      )
    );

    const queueCheckOutLocally = async () => {
      await enqueueAttendanceItem({
        queueId: `q-${generateUuid()}`,
        idempotencyKey: generateUuid(),
        authUid,
        actorId: actor.id,
        subjectId: selectedEmployee.id,
        subjectNameAr: selectedEmployee.fullNameAr,
        subjectNameEn: selectedEmployee.fullNameEn,
        eventType: 'CHECK_OUT',
        missionId: latestCheckIn.missionId,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather: previewWeather ?? latestCheckIn.weather,
        isMockLocation: false,
        photoProofName: null,
        capturedAtClient,
        notes: notes || (locale === 'ar' ? 'انتهاء الوردية الميدانية' : 'End of field shift'),
        shiftDurationMinutes: estMinutes,
        shiftId: checkoutShiftEval.shiftId,
        shiftCode: checkoutShiftEval.shiftCode,
        shiftStatus: checkoutShiftEval.shiftStatus,
        earlyLeaveMinutes: checkoutShiftEval.earlyLeaveMinutes || null,
        overtimeMinutes: checkoutShiftEval.overtimeMinutes || null,
        anomalyFlags: [],
        queuedAt: new Date().toISOString(),
        attempts: 0,
      });
      setFeedback({
        kind: 'warning',
        message:
          locale === 'ar'
            ? `تم حفظ تسجيل الانصراف محليًا وستتم مزامنته تلقائيًا عند عودة الاتصال · ${formatShiftStatusLabel(checkoutShiftEval.shiftStatus, locale, checkoutShiftEval)}.`
            : `Check-out saved to offline queue and will sync automatically when back online · ${formatShiftStatusLabel(checkoutShiftEval.shiftStatus, locale, checkoutShiftEval)}.`,
      });
    };

    try {
      if (forceOffline || isBrowserOffline) {
        await queueCheckOutLocally();
        return;
      }

      const verified = await verifyWithServer({
        targetLat: lat,
        targetLng: lng,
        targetAccuracyM: accuracyM,
        capturedAtClient,
        isMock: false,
        previousEvent: latestCheckIn,
      });

      const serverCheckoutShift = evaluateShiftCompliance(
        selectedEmployee,
        shiftSchedules,
        'CHECK_OUT',
        verified.serverRecordedAt
      );

      const shiftMinutes = Math.max(
        1,
        Math.round(
          (Date.parse(verified.serverRecordedAt) - Date.parse(latestCheckIn.recordedAtServer)) /
            60_000
        )
      );
      const created = await recordAttendanceEvent(authUid, actor, selectedEmployee, {
        eventType: 'CHECK_OUT',
        missionId: latestCheckIn.missionId,
        lat,
        lng,
        accuracyM,
        addressLabelAr: placeLabel.ar,
        addressLabelEn: placeLabel.en,
        weather: verified.weather,
        isMockLocation: false,
        photoProofName: null,
        capturedAtClient,
        recordedAtServer: verified.serverRecordedAt,
        verificationSource: verified.verificationSource,
        clockSkewSec: verified.clockSkewSec,
        anomalyFlags: verified.anomalyFlags,
        shiftId: serverCheckoutShift.shiftId,
        shiftCode: serverCheckoutShift.shiftCode,
        shiftStatus: serverCheckoutShift.shiftStatus,
        earlyLeaveMinutes: serverCheckoutShift.earlyLeaveMinutes || null,
        overtimeMinutes: serverCheckoutShift.overtimeMinutes || null,
        notes: notes || (locale === 'ar' ? 'انتهاء الوردية الميدانية' : 'End of field shift'),
        shiftDurationMinutes: shiftMinutes,
      });
      setPreviewWeather(created.weather);
      const shiftLabel = formatShiftStatusLabel(created.shiftStatus, locale, created);
      setFeedback({
        kind: created.syncState === 'FLAGGED' ? 'warning' : 'success',
        message:
          locale === 'ar'
            ? `تم تسجيل الانصراف داخل مصر (${created.shiftDurationMinutes ?? 0} دقيقة) · ${shiftLabel}.`
            : `Check-out recorded in Egypt (${created.shiftDurationMinutes ?? 0} min shift) · ${shiftLabel}.`,
        event: created,
      });
      await onRefresh();
    } catch (err) {
      if (isLikelyNetworkError(err)) {
        await queueCheckOutLocally();
        return;
      }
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

        {/* Assigned Shift Schedule & Live Compliance Preview */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-[#EDF4FA]/60 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-800">
            <Clock className="h-4 w-4 shrink-0 text-[#0F4C81]" />
            {assignedShift ? (
              <span>
                <span className="font-semibold">
                  {locale === 'ar' ? assignedShift.nameAr : assignedShift.nameEn}
                </span>{' '}
                <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                  ({assignedShift.startTime}–{assignedShift.endTime} · +{assignedShift.gracePeriodMin}m)
                </span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span className="text-[11px] text-slate-500">
                  {assignedShift.targetType === 'EMPLOYEE'
                    ? locale === 'ar' ? 'وردية خاصة' : 'Individual'
                    : locale === 'ar' ? 'وردية القسم' : 'Department'}
                </span>
              </span>
            ) : (
              <span className="text-slate-600">
                {locale === 'ar'
                  ? 'لا توجد وردية عمل نشطة مرتبطة بهذا الموظف أو قسمه.'
                  : 'No active shift schedule assigned to this employee or department.'}
              </span>
            )}
          </div>
          <span
            className={`font-semibold ${
              liveShiftPreview.shiftStatus === 'LATE' ||
              liveShiftPreview.shiftStatus === 'EARLY_LEAVE'
                ? 'text-[#B45309]'
                : liveShiftPreview.shiftStatus === 'ON_TIME' ||
                    liveShiftPreview.shiftStatus === 'OVERTIME'
                  ? 'text-[#15803D]'
                  : 'text-slate-500'
            }`}
          >
            {formatShiftStatusLabel(liveShiftPreview.shiftStatus, locale, liveShiftPreview)}
          </span>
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

        <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
              <Camera className="h-3.5 w-3.5 text-[#0F4C81]" />
              {locale === 'ar' ? 'صورة إثبات الموقع' : 'Site Proof Photo'}
              {empCategory?.requirePhotoProof ? (
                <span className="text-[11px] font-semibold text-[#B91C1C]">
                  ({locale === 'ar' ? 'مطلوبة' : 'Required'})
                </span>
              ) : (
                <span className="text-[11px] font-normal text-slate-500">
                  ({locale === 'ar' ? 'اختيارية' : 'Optional'})
                </span>
              )}
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700">
              <input
                type="checkbox"
                checked={cameraOnly}
                onChange={(e) => handleToggleCameraOnly(e.target.checked)}
                className="rounded border-slate-300 text-[#0F4C81]"
              />
              <span>{locale === 'ar' ? 'التقاط بالكاميرا فقط' : 'Camera Only'}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={compressingPhoto}
              onClick={() => {
                setPhotoError(null);
                setCameraModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
            >
              <Camera className="h-3.5 w-3.5" />
              {compressingPhoto
                ? locale === 'ar'
                  ? 'جاري الضغط...'
                  : 'Compressing...'
                : photoProof
                  ? locale === 'ar'
                    ? 'إعادة الالتقاط بالكاميرا'
                    : 'Retake with Camera'
                  : locale === 'ar'
                    ? 'التقاط بالكاميرا'
                    : 'Capture with Camera'}
            </button>

            <input
              ref={nativeCameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                handleCloseCamera();
                void handlePhotoSelect(e);
              }}
              className="hidden"
            />
            {!cameraOnly && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={compressingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {locale === 'ar' ? 'رفع من الملفات' : 'Upload File'}
                </button>
              </>
            )}

            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-[#0F4C81]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {locale === 'ar' ? 'إعدادات الكاميرا' : 'Camera Settings'}
              </button>
            )}
          </div>

          {photoError && (
            <div className="text-xs font-medium text-[#B91C1C]">{photoError}</div>
          )}

          {photoProof && (
            <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-2">
              <img
                src={photoProof.dataUrl}
                alt={photoProof.fileName}
                className="h-14 w-14 shrink-0 rounded-md object-cover"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-slate-900">
                  {photoProof.fileName}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  {Math.max(1, Math.round(photoProof.byteSize / 1024))} KB · JPEG
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPhotoProof(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-[#B91C1C]"
                aria-label={locale === 'ar' ? 'إزالة الصورة' : 'Remove photo'}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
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

        {/* Super Admin-only collapsed test mode (hidden from regular field employees) */}
        {isSuperAdmin && (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70">
            <button
              type="button"
              onClick={() => setSandboxOpen((prev) => !prev)}
              className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-[#0F4C81]" />
                {locale === 'ar'
                  ? 'وضع الاختبار (المشرف العام فقط)'
                  : 'Admin Test Mode (Super Admin Only)'}
              </span>
              {sandboxOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            {sandboxOpen && (
              <div className="space-y-3 border-t border-slate-200 px-3.5 py-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={offlineQueued}
                      onChange={(e) => setOfflineQueued(e.target.checked)}
                      className="rounded border-slate-300 text-[#0F4C81]"
                    />
                    <WifiOff className="h-3.5 w-3.5 text-slate-400" />
                    <span>{locale === 'ar' ? 'محاكاة عدم الاتصال' : 'Simulate Offline'}</span>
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
                    <option value="">{locale === 'ar' ? 'الطقس الحي' : 'Live Weather'}</option>
                    <option value="heat">{locale === 'ar' ? 'محاكاة حر (43.2°م)' : 'Test Heat (43.2°C)'}</option>
                    <option value="wind">{locale === 'ar' ? 'محاكاة رياح (56.4 كم/س)' : 'Test Wind (56.4 km/h)'}</option>
                    <option value="rain">{locale === 'ar' ? 'محاكاة أمطار (18.5 مم)' : 'Test Rain (18.5 mm)'}</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={idempotencyKey}
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-600"
                  />
                  <button
                    type="button"
                    onClick={() => setIdempotencyKey(generateUuid())}
                    className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {locale === 'ar' ? 'مفتاح جديد' : 'New Key'}
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !insideEgypt}
                    onClick={() => handleCheckIn(true)}
                    className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {locale === 'ar' ? 'إرسال بنفس المفتاح' : 'Reuse Key'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            disabled={submitting || compressingPhoto || !insideEgypt}
            onClick={() => handleCheckIn(false)}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#0F4C81] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-50"
          >
            <MapPin className="h-4 w-4" />
            {locale === 'ar' ? 'تسجيل حضور مع الطقس' : 'Record Check-In'}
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

      {/* Live Camera-Only Capture Modal */}
      {cameraModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4"
          onClick={handleCloseCamera}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Camera className="h-4 w-4 text-[#0F4C81]" />
                {locale === 'ar' ? 'التقاط صورة الموقع بالكاميرا' : 'Live Camera Proof Capture'}
              </div>
              <button
                type="button"
                onClick={handleCloseCamera}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label={locale === 'ar' ? 'إغلاق الكاميرا' : 'Close camera'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-slate-950">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-cover ${cameraStatus === 'ready' ? 'opacity-100' : 'opacity-0'}`}
                />
                {cameraStatus === 'starting' && (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-200">
                    {locale === 'ar' ? 'جاري تشغيل الكاميرا...' : 'Starting camera...'}
                  </div>
                )}
                {cameraStatus === 'error' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-xs text-red-100">
                    <AlertTriangle className="h-6 w-6 text-red-400" />
                    <span className="max-w-sm leading-relaxed">{cameraError}</span>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => nativeCameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-100"
                      >
                        <Camera className="h-3.5 w-3.5 text-[#0F4C81]" />
                        {locale === 'ar' ? 'فتح كاميرا الجهاز' : 'Open Device Camera'}
                      </button>
                      {onOpenSettings && (
                        <button
                          type="button"
                          onClick={handleOpenCameraSettings}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/40 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-white/20"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          {locale === 'ar' ? 'إعدادات الكاميرا' : 'Camera Settings'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {activeCameraLabel && cameraStatus === 'ready' && (
                <div className="truncate text-[11px] text-slate-500">
                  {locale === 'ar' ? 'الكاميرا النشطة: ' : 'Active camera: '}
                  <span className="font-medium text-slate-700">{activeCameraLabel}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {detectedCameras.length > 1 ? (
                    <select
                      value={selectedCameraId ?? ''}
                      onChange={(e) => {
                        const nextId = e.target.value || null;
                        const matched = detectedCameras.find((c) => c.deviceId === nextId);
                        setSelectedCameraId(nextId);
                        writeCameraPrefs({
                          preferredDeviceId: nextId,
                          preferredLabel: matched?.label ?? null,
                        });
                      }}
                      className="max-w-[190px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#0F4C81] focus:outline-none"
                      aria-label={locale === 'ar' ? 'اختر الكاميرا' : 'Select camera'}
                    >
                      <option value="">
                        {locale === 'ar' ? 'تلقائي' : 'Automatic'}
                      </option>
                      {detectedCameras.map((cam) => (
                        <option key={cam.deviceId || cam.index} value={cam.deviceId}>
                          {cam.label}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => {
                      const nextFacing = cameraFacing === 'environment' ? 'user' : 'environment';
                      setSelectedCameraId(null);
                      setCameraFacing(nextFacing);
                      writeCameraPrefs({
                        preferredDeviceId: null,
                        preferredLabel: null,
                        preferredFacing: nextFacing,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {locale === 'ar'
                      ? cameraFacing === 'environment'
                        ? 'الكاميرا الأمامية'
                        : 'الكاميرا الخلفية'
                      : cameraFacing === 'environment'
                        ? 'Switch to Front'
                        : 'Switch to Rear'}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCloseCamera}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {locale === 'ar' ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={cameraStatus !== 'ready' || compressingPhoto}
                    onClick={handleCaptureSnapshot}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F4C81] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    {compressingPhoto
                      ? locale === 'ar'
                        ? 'جاري الحفظ...'
                        : 'Saving...'
                      : locale === 'ar'
                        ? 'التقاط الصورة'
                        : 'Take Snapshot'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
