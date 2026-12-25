import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Building2, Check, Crosshair, Languages, Loader2, MapPin, Plus, X } from 'lucide-react';
import type {
  AppLocale,
  BranchRecord,
  CairoSitePreset,
  MissionPriority,
  MissionRecord,
  MissionStatus,
  UserRecord,
  WorkerCategoryPolicy,
} from '../types';
import { PRIORITY_LABELS, STATUS_LABELS, formatDateTime, t } from '../i18n';
import { auth } from '../firebase';
import {
  appendMissionTrailPoint,
  createMissionRecord,
  transitionMission,
} from '../firestoreRepo';
import {
  DEFAULT_CAIRO_COORDS,
  EGYPT_BOUNDS,
  isInsideEgypt,
  resolveEgyptPlaceLabel,
  type EgyptGeoSearchResult,
} from '../egyptGeo';
import { EgyptMapSearchBar } from './EgyptMapSearchBar';

interface MissionsViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  branches: BranchRecord[];
  missions: MissionRecord[];
  sites: CairoSitePreset[];
  onRefresh: () => void | Promise<void>;
  showCreateModal: boolean;
  setShowCreateModal: (open: boolean) => void;
}

type DestinationMode = 'branch' | 'map';

export function MissionsView({
  locale,
  authUid,
  actor,
  users,
  categories,
  branches,
  missions,
  sites,
  onRefresh,
  showCreateModal,
  setShowCreateModal,
}: MissionsViewProps) {
  const copy = t(locale);
  const isAr = locale === 'ar';
  const [statusFilter, setStatusFilter] = useState<'ALL' | MissionStatus>('ALL');
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(
    missions[0]?.id ?? null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [transitionNote, setTransitionNote] = useState('');
  const [transitioningId, setTransitioningId] = useState<string | null>(null);

  // Build available registered branches (prefer Firestore branches; fall back to presets if none seeded yet)
  const registeredBranches = useMemo<BranchRecord[]>(() => {
    const activeFromDb = branches.filter((b) => b.isActive);
    if (activeFromDb.length > 0) return activeFromDb;
    return branches;
  }, [branches]);

  // Create form state
  const [titleAr, setTitleAr] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [translatingTitle, setTranslatingTitle] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const titleEnManuallyEditedRef = useRef(false);
  const translateAbortRef = useRef<AbortController | null>(null);
  const translateSeqRef = useRef(0);
  const [descriptionEn, setDescriptionEn] = useState('');
  const [descriptionAr, setDescriptionAr] = useState('');
  const [empId, setEmpId] = useState(
    actor.role === 'EMPLOYEE'
      ? actor.id
      : users.find((u) => u.role === 'EMPLOYEE' && u.status === 'ACTIVE')?.id ?? actor.id
  );
  const [destinationMode, setDestinationMode] = useState<DestinationMode>('branch');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(registeredBranches[0]?.id ?? '');
  const [mapLat, setMapLat] = useState<number>(
    registeredBranches[0]?.lat ?? DEFAULT_CAIRO_COORDS.lat
  );
  const [mapLng, setMapLng] = useState<number>(
    registeredBranches[0]?.lng ?? DEFAULT_CAIRO_COORDS.lng
  );
  const [mapAddressEn, setMapAddressEn] = useState<string>(
    resolveEgyptPlaceLabel(DEFAULT_CAIRO_COORDS.lat, DEFAULT_CAIRO_COORDS.lng).en
  );
  const [mapAddressAr, setMapAddressAr] = useState<string>(
    resolveEgyptPlaceLabel(DEFAULT_CAIRO_COORDS.lat, DEFAULT_CAIRO_COORDS.lng).ar
  );
  const [geofenceM, setGeofenceM] = useState(registeredBranches[0]?.geofenceRadiusM ?? 150);
  const [priority, setPriority] = useState<MissionPriority>('NORMAL');
  const [creating, setCreating] = useState(false);

  // Interactive destination picker map refs
  const pickerContainerRef = useRef<HTMLDivElement | null>(null);
  const pickerMapRef = useRef<L.Map | null>(null);
  const pickerMarkerRef = useRef<L.CircleMarker | null>(null);
  const pickerCircleRef = useRef<L.Circle | null>(null);
  const destinationModeRef = useRef<DestinationMode>(destinationMode);
  const reverseAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    destinationModeRef.current = destinationMode;
  }, [destinationMode]);

  const requestArabicToEnglishTranslation = useCallback(
    async (arabicText: string, force = false): Promise<string | null> => {
      const cleaned = arabicText.trim();
      if (!cleaned || !/[\u0600-\u06FF]/.test(cleaned)) return null;
      if (!force && titleEnManuallyEditedRef.current) return null;

      translateAbortRef.current?.abort();
      const controller = new AbortController();
      translateAbortRef.current = controller;
      const seq = ++translateSeqRef.current;

      setTranslatingTitle(true);
      setTranslateError(null);
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) return null;

        const resp = await fetch('/v1/translate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            text: cleaned,
            sourceLang: 'ar',
            targetLang: 'en',
          }),
          signal: controller.signal,
        });

        const payload = (await resp.json().catch(() => ({}))) as {
          translatedText?: string;
          error?: string;
        };

        if (seq !== translateSeqRef.current || controller.signal.aborted) return null;

        if (!resp.ok || !payload.translatedText) {
          setTranslateError(
            payload.error ??
              (isAr ? 'تعذر ترجمة العنوان تلقائياً.' : 'Unable to auto-translate title.')
          );
          return null;
        }

        if (force || !titleEnManuallyEditedRef.current) {
          setTitleEn(payload.translatedText);
          if (force) titleEnManuallyEditedRef.current = false;
        }
        return payload.translatedText;
      } catch (err) {
        if (controller.signal.aborted || seq !== translateSeqRef.current) return null;
        setTranslateError(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر ترجمة العنوان تلقائياً.'
              : 'Unable to auto-translate title.'
        );
        return null;
      } finally {
        if (seq === translateSeqRef.current) {
          setTranslatingTitle(false);
        }
      }
    },
    [isAr]
  );

  // Debounced auto-translation from Arabic title -> English title
  useEffect(() => {
    if (!showCreateModal) return;
    const cleaned = titleAr.trim();
    if (!cleaned) {
      translateAbortRef.current?.abort();
      setTranslatingTitle(false);
      setTranslateError(null);
      if (!titleEnManuallyEditedRef.current) {
        setTitleEn('');
      }
      return;
    }
    if (!/[\u0600-\u06FF]/.test(cleaned) || titleEnManuallyEditedRef.current) return;

    const timer = window.setTimeout(() => {
      void requestArabicToEnglishTranslation(cleaned, false);
    }, 650);

    return () => window.clearTimeout(timer);
  }, [titleAr, showCreateModal, requestArabicToEnglishTranslation]);

  useEffect(() => {
    if (!showCreateModal) {
      translateAbortRef.current?.abort();
      setTranslatingTitle(false);
      setTranslateError(null);
      titleEnManuallyEditedRef.current = false;
    }
  }, [showCreateModal]);

  const applyReverseAddressLookup = (lat: number, lng: number) => {
    const fallback = resolveEgyptPlaceLabel(lat, lng);
    setMapAddressEn(fallback.en);
    setMapAddressAr(fallback.ar);
    if (!isInsideEgypt(lat, lng)) return;

    reverseAbortRef.current?.abort();
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    fetch(`/v1/geo/reverse?lat=${lat}&lng=${lng}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { ar?: string; en?: string } | null) => {
        if (!json || controller.signal.aborted) return;
        if (json.en) setMapAddressEn(json.en);
        if (json.ar) setMapAddressAr(json.ar);
      })
      .catch(() => {
        // Keep immediate fallback label if reverse lookup fails
      });
  };

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);

  const selectedBranch = useMemo(
    () =>
      registeredBranches.find((b) => b.id === selectedBranchId) ??
      registeredBranches[0] ??
      null,
    [registeredBranches, selectedBranchId]
  );

  // Ensure selectedBranchId stays valid when registeredBranches updates
  useEffect(() => {
    if (!registeredBranches.some((b) => b.id === selectedBranchId) && registeredBranches[0]) {
      setSelectedBranchId(registeredBranches[0].id);
    }
  }, [registeredBranches, selectedBranchId]);

  const activeLat =
    destinationMode === 'branch' ? (selectedBranch?.lat ?? mapLat) : mapLat;
  const activeLng =
    destinationMode === 'branch' ? (selectedBranch?.lng ?? mapLng) : mapLng;
  const insideEgypt = isInsideEgypt(activeLat, activeLng);

  // Initialize / tear down Leaflet picker map inside Create Mission Modal
  useEffect(() => {
    if (!showCreateModal || !pickerContainerRef.current) return;

    const initialLat =
      destinationModeRef.current === 'branch'
        ? selectedBranch?.lat ?? mapLat
        : mapLat;
    const initialLng =
      destinationModeRef.current === 'branch'
        ? selectedBranch?.lng ?? mapLng
        : mapLng;

    const map = L.map(pickerContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: 13,
      zoomControl: true,
    });

    const streetLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
    );
    const topoLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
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
        opacity: 0.35,
      }
    ).addTo(map);

    const circle = L.circle([initialLat, initialLng], {
      radius: Math.max(25, geofenceM),
      color: '#0F4C81',
      weight: 2,
      fillColor: '#0F4C81',
      fillOpacity: 0.14,
    }).addTo(map);

    const marker = L.circleMarker([initialLat, initialLng], {
      radius: 8,
      color: '#FFFFFF',
      weight: 2.5,
      fillColor: '#0F4C81',
      fillOpacity: 1,
    }).addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (destinationModeRef.current !== 'map') return;
      const clickedLat = Number(e.latlng.lat.toFixed(5));
      const clickedLng = Number(e.latlng.lng.toFixed(5));
      setMapLat(clickedLat);
      setMapLng(clickedLng);
      applyReverseAddressLookup(clickedLat, clickedLng);
    });

    pickerMapRef.current = map;
    pickerMarkerRef.current = marker;
    pickerCircleRef.current = circle;

    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 60);

    return () => {
      window.clearTimeout(timer);
      map.remove();
      pickerMapRef.current = null;
      pickerMarkerRef.current = null;
      pickerCircleRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCreateModal]);

  // Keep picker map marker, geofence circle, and viewport synced with active coordinates & mode
  useEffect(() => {
    const map = pickerMapRef.current;
    const marker = pickerMarkerRef.current;
    const circle = pickerCircleRef.current;
    if (!map || !marker || !circle) return;

    const color = insideEgypt ? '#0F4C81' : '#B91C1C';
    marker.setLatLng([activeLat, activeLng]);
    marker.setStyle({ fillColor: color });
    circle.setLatLng([activeLat, activeLng]);
    circle.setRadius(Math.max(25, Math.min(5000, Number(geofenceM) || 150)));
    circle.setStyle({ color, fillColor: color });
    map.flyTo([activeLat, activeLng], Math.max(map.getZoom(), 13), { duration: 0.35 });
  }, [activeLat, activeLng, geofenceM, insideEgypt]);

  const handleSelectBranch = (branchId: string) => {
    setSelectedBranchId(branchId);
    const br = registeredBranches.find((b) => b.id === branchId);
    if (br) {
      setGeofenceM(br.geofenceRadiusM);
    }
  };

  const handleSwitchDestinationMode = (mode: DestinationMode) => {
    setDestinationMode(mode);
    setModalError(null);
    if (mode === 'branch' && selectedBranch) {
      setGeofenceM(selectedBranch.geofenceRadiusM);
    }
    window.setTimeout(() => {
      pickerMapRef.current?.invalidateSize();
    }, 40);
  };

  const handleSelectMapSearchResult = (item: EgyptGeoSearchResult) => {
    reverseAbortRef.current?.abort();
    setModalError(null);
    setMapLat(item.lat);
    setMapLng(item.lng);
    setMapAddressEn(item.addressEn);
    setMapAddressAr(item.addressAr);
    const targetZoom = item.kind === 'city' ? 13 : item.kind === 'area' ? 14 : 16;
    window.setTimeout(() => {
      pickerMapRef.current?.flyTo([item.lat, item.lng], targetZoom, { duration: 0.45 });
    }, 30);
  };

  const handleUseCurrentLocationOnMap = () => {
    setModalError(null);
    if (!navigator.geolocation) {
      setModalError(
        isAr
          ? 'المتصفح لا يدعم تحديد الموقع المباشر. انقر على الخريطة لاختيار الوجهة.'
          : 'Browser geolocation is unavailable. Click directly on the map to place the destination pin.'
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextLat = Number(pos.coords.latitude.toFixed(5));
        const nextLng = Number(pos.coords.longitude.toFixed(5));
        setMapLat(nextLat);
        setMapLng(nextLng);
        applyReverseAddressLookup(nextLat, nextLng);
      },
      () => {
        setModalError(
          isAr
            ? 'تعذر الوصول لموقع الجهاز. يرجى النقر على الخريطة لتحديد الوجهة.'
            : 'Unable to read device GPS. Click anywhere on the map to pick a destination.'
        );
      },
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 15000 }
    );
  };

  const filteredMissions = useMemo(() => {
    if (statusFilter === 'ALL') return missions;
    return missions.filter((m) => m.status === statusFilter);
  }, [missions, statusFilter]);

  const selectedMission = useMemo(
    () => filteredMissions.find((m) => m.id === selectedMissionId) ?? filteredMissions[0] ?? null,
    [filteredMissions, selectedMissionId]
  );

  const canApprove = actor.role === 'SUPER_ADMIN' || actor.role === 'DIRECT_MANAGER';

  const handleTransition = async (missionId: string, toStatus: MissionStatus) => {
    setErrorMsg(null);
    const mission = missions.find((m) => m.id === missionId);
    if (!mission || transitioningId) return;
    setTransitioningId(missionId);
    try {
      const noteText = transitionNote.trim();
      const reason =
        noteText ||
        (toStatus === 'COMPLETED' && mission.employeeId === actor.id && !canApprove
          ? `Ended directly by assigned employee (${actor.employeeCode})`
          : `Updated via web console by ${actor.employeeCode}`);

      await transitionMission(authUid, actor, mission, toStatus, reason);
      setTransitionNote('');

      // Best-effort GPS checkpoint on lifecycle milestones for Route Playback timeline
      if (['EN_ROUTE', 'ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(toStatus)) {
        const recordPoint = async () => {
          let lat = mission.destinationLat;
          let lng = mission.destinationLng;
          let accuracyM = 25;
          let speedMps = 0;
          let bearingDeg = 0;
          if (navigator.geolocation) {
            await new Promise<void>((resolve) => {
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  if (isInsideEgypt(pos.coords.latitude, pos.coords.longitude)) {
                    lat = pos.coords.latitude;
                    lng = pos.coords.longitude;
                    accuracyM = Math.round(pos.coords.accuracy || 15);
                    speedMps = pos.coords.speed ?? 0;
                    bearingDeg = pos.coords.heading ?? 0;
                  }
                  resolve();
                },
                () => resolve(),
                { enableHighAccuracy: false, timeout: 3500, maximumAge: 15000 }
              );
            });
          }
          await appendMissionTrailPoint(
            {
              missionId: mission.id,
              employeeId: mission.employeeId,
              managerId: mission.managerId,
            },
            {
              lat,
              lng,
              recordedAt: new Date().toISOString(),
              source: 'STATUS_CHANGE',
              accuracyM,
              speedMps,
              bearingDeg,
              status: toStatus,
              labelAr: `${STATUS_LABELS[toStatus].ar}${noteText ? ` · ${noteText}` : ''}`.slice(0, 140),
              labelEn: `${STATUS_LABELS[toStatus].en}${noteText ? ` · ${noteText}` : ''}`.slice(0, 140),
            }
          );
        };
        void recordPoint().catch(() => undefined);
      }

      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transition rejected.');
    } finally {
      setTransitioningId(null);
    }
  };

  const handleCreateMission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!titleEn.trim() && !titleAr.trim()) return;
    setModalError(null);
    setErrorMsg(null);

    if (!insideEgypt) {
      setModalError(
        isAr
          ? 'يجب أن تكون وجهة المهمة داخل حدود جمهورية مصر العربية.'
          : 'Mission destination coordinates must be within Egypt.'
      );
      return;
    }

    const assignedEmp = users.find((u) => u.id === empId) ?? actor;
    const isBranch = destinationMode === 'branch';

    if (isBranch && !selectedBranch) {
      setModalError(
        isAr ? 'يرجى اختيار فرع مسجل من القائمة.' : 'Please select a registered branch.'
      );
      return;
    }

    const resolvedLabel = resolveEgyptPlaceLabel(activeLat, activeLng);
    const destAddressAr = isBranch
      ? selectedBranch!.addressAr || selectedBranch!.nameAr
      : mapAddressAr.trim() || mapAddressEn.trim() || resolvedLabel.ar;
    const destAddressEn = isBranch
      ? selectedBranch!.addressEn || selectedBranch!.nameEn
      : mapAddressEn.trim() || mapAddressAr.trim() || resolvedLabel.en;

    setCreating(true);
    try {
      let resolvedTitleEn = titleEn.trim();
      if (!resolvedTitleEn && /[\u0600-\u06FF]/.test(titleAr.trim())) {
        const autoTranslated = await requestArabicToEnglishTranslation(titleAr.trim(), true);
        if (autoTranslated) {
          resolvedTitleEn = autoTranslated;
        }
      }

      const created = await createMissionRecord(authUid, actor, {
        titleAr: titleAr.trim() || resolvedTitleEn,
        titleEn: resolvedTitleEn || titleAr.trim(),
        descriptionAr: descriptionAr.trim() || descriptionEn.trim(),
        descriptionEn: descriptionEn.trim() || descriptionAr.trim(),
        employeeId: assignedEmp.id,
        managerId: assignedEmp.managerId ?? actor.managerId ?? 'u-admin-1',
        destinationLat: activeLat,
        destinationLng: activeLng,
        destinationAddressAr: destAddressAr,
        destinationAddressEn: destAddressEn,
        geofenceRadiusM: geofenceM,
        priority,
      });
      setShowCreateModal(false);
      setTitleAr('');
      setTitleEn('');
      titleEnManuallyEditedRef.current = false;
      setTranslateError(null);
      setDescriptionAr('');
      setDescriptionEn('');
      setModalError(null);
      setSelectedMissionId(created.id);
      await onRefresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create mission.');
    } finally {
      setCreating(false);
    }
  };

  const statusTabs: Array<'ALL' | MissionStatus> = [
    'ALL',
    'PENDING_APPROVAL',
    'APPROVED',
    'EN_ROUTE',
    'ARRIVED',
    'IN_PROGRESS',
    'COMPLETED',
  ];

  const getNextActions = (
    m: MissionRecord
  ): Array<{ label: string; to: MissionStatus; primary?: boolean }> => {
    const isOwner = m.employeeId === actor.id;
    const isTerminal =
      m.status === 'COMPLETED' || m.status === 'CANCELLED' || m.status === 'REJECTED';
    if (isTerminal) return [];

    const actions: Array<{ label: string; to: MissionStatus; primary?: boolean }> = [];

    if (m.status === 'PENDING_APPROVAL' && canApprove) {
      actions.push({ label: copy.approve, to: 'APPROVED', primary: true });
      actions.push({ label: copy.reject, to: 'REJECTED' });
    } else if (m.status === 'APPROVED' && (isOwner || canApprove)) {
      actions.push({ label: isAr ? 'بدء التحرك' : 'Start En Route', to: 'EN_ROUTE', primary: true });
    } else if (m.status === 'EN_ROUTE' && (isOwner || canApprove)) {
      actions.push({ label: isAr ? 'تسجيل الوصول' : 'Mark Arrived', to: 'ARRIVED', primary: true });
    } else if (m.status === 'ARRIVED' && (isOwner || canApprove)) {
      actions.push({ label: isAr ? 'بدء التنفيذ' : 'Start Work', to: 'IN_PROGRESS', primary: true });
    } else if (m.status === 'IN_PROGRESS' && (isOwner || canApprove)) {
      actions.push({ label: isAr ? 'إتمام المهمة' : 'Complete Mission', to: 'COMPLETED', primary: true });
    }

    // Employees can always end/complete their own active mission directly without manager approval
    if (
      (isOwner || canApprove) &&
      m.status !== 'IN_PROGRESS' &&
      !actions.some((a) => a.to === 'COMPLETED')
    ) {
      actions.push({
        label: isAr ? 'إنهاء المهمة الآن' : 'End Mission',
        to: 'COMPLETED',
        primary: actions.length === 0,
      });
    }

    return actions;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {statusTabs.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                statusFilter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'ALL' ? (isAr ? 'الكل' : 'All') : STATUS_LABELS[tab][locale]}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            setModalError(null);
            setShowCreateModal(true);
          }}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63]"
        >
          <Plus className="h-3.5 w-3.5" />
          {copy.newMission}
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-[#B91C1C]">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Missions Table */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-8">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start">{isAr ? 'المهمة' : 'Mission'}</th>
                  <th className="px-4 py-3 text-start">{isAr ? 'الموظف' : 'Assignee'}</th>
                  <th className="px-4 py-3 text-start">{isAr ? 'الحالة' : 'Status'}</th>
                  <th className="px-4 py-3 text-end">{isAr ? 'النطاق' : 'Geofence'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMissions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-xs text-slate-500">
                      {copy.noData}
                    </td>
                  </tr>
                ) : (
                  filteredMissions.map((m) => {
                    const emp = userMap.get(m.employeeId);
                    const cat = emp ? catMap.get(emp.workerCategory) : null;
                    const isSelected = selectedMission?.id === m.id;
                    return (
                      <tr
                        key={m.id}
                        onClick={() => setSelectedMissionId(m.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#EDF4FA]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">
                            {isAr ? m.titleAr : m.titleEn}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                            {m.referenceCode} · {PRIORITY_LABELS[m.priority][locale]} ·{' '}
                            {isAr ? m.destinationAddressAr : m.destinationAddressEn}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div className="font-medium text-slate-800">
                            {isAr ? emp?.fullNameAr : emp?.fullNameEn}
                          </div>
                          <div className="text-slate-500">
                            {isAr ? cat?.nameAr : cat?.nameEn}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-slate-800">
                          {STATUS_LABELS[m.status][locale]}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-600 tabular-nums">
                          {m.geofenceRadiusM} {copy.meters}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Selected Mission Details & Transitions */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4">
          {selectedMission ? (
            <div className="space-y-4">
              <div>
                <div className="font-mono text-xs text-slate-500 tabular-nums">
                  {selectedMission.referenceCode} · {STATUS_LABELS[selectedMission.status][locale]}
                </div>
                <h3 className="mt-1 text-base font-semibold text-slate-900">
                  {isAr ? selectedMission.titleAr : selectedMission.titleEn}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                  {isAr ? selectedMission.descriptionAr : selectedMission.descriptionEn}
                </p>
              </div>

              <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F4C81]" />
                <div>
                  <div className="font-medium">
                    {isAr
                      ? selectedMission.destinationAddressAr
                      : selectedMission.destinationAddressEn}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                    {selectedMission.destinationLat.toFixed(4)},{' '}
                    {selectedMission.destinationLng.toFixed(4)} · {selectedMission.geofenceRadiusM}
                    {copy.meters}
                  </div>
                </div>
              </div>

              {getNextActions(selectedMission).length > 0 && (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={transitionNote}
                    onChange={(e) => setTransitionNote(e.target.value)}
                    placeholder={
                      isAr
                        ? 'ملاحظة اختيارية عند تحديث أو إنهاء المهمة...'
                        : 'Optional note when updating or ending mission...'
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-2">
                    {getNextActions(selectedMission).map((act) => (
                      <button
                        key={act.to}
                        type="button"
                        disabled={transitioningId === selectedMission.id}
                        onClick={() => handleTransition(selectedMission.id, act.to)}
                        className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                          act.primary
                            ? 'bg-[#0F4C81] text-white hover:bg-[#0B3A63]'
                            : act.to === 'COMPLETED'
                              ? 'border border-emerald-300 bg-emerald-50 text-[#15803D] hover:bg-emerald-100'
                              : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {(act.primary || act.to === 'COMPLETED') && <Check className="h-3.5 w-3.5" />}
                        {act.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="border-t border-slate-100 pt-4">
                <h4 className="mb-2.5 text-xs font-semibold text-slate-800">
                  {isAr ? 'سجل انتقالات الحالة' : 'Lifecycle History'}
                </h4>
                <div className="space-y-2.5">
                  {selectedMission.history.map((h, i) => (
                    <div key={`${h.createdAt}-${i}`} className="text-xs">
                      <div className="font-medium text-slate-800">
                        {h.fromStatus ? `${STATUS_LABELS[h.fromStatus][locale]} → ` : ''}
                        {STATUS_LABELS[h.toStatus][locale]}
                      </div>
                      <div className="text-slate-500 tabular-nums">
                        {formatDateTime(h.createdAt, locale)} · {h.reason}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-slate-500">{copy.noData}</div>
          )}
        </div>
      </div>

      {/* Create Mission Modal (Dual Destination Picker: Registered Branch OR Map) */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreateMission}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">{copy.newMission}</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {actor.role === 'EMPLOYEE'
                    ? isAr
                      ? 'حدّد عنوان المهمة واختر الوجهة عبر الخريطة أو من الفروع المسجلة (ترسل للاعتماد).'
                      : 'Enter mission details and choose a destination by Map or Registered Branch (submitted for approval).'
                    : isAr
                      ? 'حدّد تفاصيل المهمة والوجهة عبر الخريطة أو من الفروع المسجلة.'
                      : 'Enter mission details and choose a destination by Map or Registered Branch.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            {/* Mission Titles (Arabic auto-translates into English) */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'عنوان المهمة (بالعربية)' : 'Title (Arabic)'}
                </label>
                <input
                  dir="rtl"
                  required={!titleEn.trim()}
                  value={titleAr}
                  onChange={(e) => setTitleAr(e.target.value)}
                  placeholder="معاينة موقع المورد"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">
                    {isAr ? 'عنوان المهمة (بالإنجليزية)' : 'Title (English)'}
                  </label>
                  <button
                    type="button"
                    disabled={translatingTitle || !/[\u0600-\u06FF]/.test(titleAr.trim())}
                    onClick={() => void requestArabicToEnglishTranslation(titleAr, true)}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:opacity-40"
                    title={isAr ? 'ترجمة من العربية' : 'Translate from Arabic'}
                  >
                    {translatingTitle ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Languages className="h-3 w-3" />
                    )}
                    {translatingTitle
                      ? isAr
                        ? 'جاري الترجمة...'
                        : 'Translating...'
                      : isAr
                        ? 'ترجمة تلقائية'
                        : 'Translate'}
                  </button>
                </div>
                <input
                  required={!titleAr.trim()}
                  value={titleEn}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setTitleEn(nextVal);
                    titleEnManuallyEditedRef.current = nextVal.trim().length > 0;
                    setTranslateError(null);
                  }}
                  placeholder="Supplier Inspection"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
                {translateError && (
                  <p className="mt-1 text-[11px] text-[#B91C1C]">{translateError}</p>
                )}
              </div>
            </div>

            {/* Assignee, Priority, Geofence */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'الموظف المكلف' : 'Assign To'}
                </label>
                <select
                  value={empId}
                  onChange={(e) => setEmpId(e.target.value)}
                  disabled={actor.role === 'EMPLOYEE'}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none disabled:bg-slate-50 disabled:text-slate-700"
                >
                  {(actor.role === 'EMPLOYEE'
                    ? [actor]
                    : users.filter((u) => u.status === 'ACTIVE')
                  ).map((u) => (
                    <option key={u.id} value={u.id}>
                      {isAr ? u.fullNameAr : u.fullNameEn}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'الأولوية' : 'Priority'}
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as MissionPriority)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                >
                  {(['LOW', 'NORMAL', 'HIGH', 'URGENT'] as MissionPriority[]).map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABELS[p][locale]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'نطاق السياج (م)' : 'Geofence (m)'}
                </label>
                <input
                  type="number"
                  min={25}
                  max={5000}
                  value={geofenceM}
                  onChange={(e) => setGeofenceM(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            {/* Destination Method Selector: Registered Branch vs Interactive Map */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  {isAr ? 'طريقة تحديد الوجهة (خياران)' : 'Destination Selection (2 Options)'}
                </span>

                <div className="inline-flex rounded-lg bg-slate-200/80 p-1">
                  <button
                    type="button"
                    onClick={() => handleSwitchDestinationMode('branch')}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      destinationMode === 'branch'
                        ? 'bg-white text-[#0F4C81] shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    {isAr ? 'فرع مسجل' : 'By Registered Branch'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchDestinationMode('map')}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      destinationMode === 'map'
                        ? 'bg-white text-[#0F4C81] shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    {isAr ? 'تحديد بالخريطة' : 'By Map'}
                  </button>
                </div>
              </div>

              {destinationMode === 'branch' ? (
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {isAr ? 'اختر الفرع المسجل' : 'Select Registered Branch'}
                    </label>
                    {registeredBranches.length === 0 ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        {isAr
                          ? 'لا توجد فروع مسجلة في قاعدة البيانات حالياً. يمكنك اختيار التحديد على الخريطة أو إضافة فروع من قسم الإدارة.'
                          : 'No registered branches exist in the database yet. Switch to Map mode or add branches in Administration.'}
                      </div>
                    ) : (
                      <select
                        value={selectedBranch?.id ?? ''}
                        onChange={(e) => handleSelectBranch(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                      >
                        {registeredBranches.map((br) => (
                          <option key={br.id} value={br.id}>
                            [{br.code}] {isAr ? br.nameAr : br.nameEn} · {br.geofenceRadiusM}{' '}
                            {copy.meters}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {selectedBranch && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                      <span className="text-slate-700">
                        {isAr ? selectedBranch.addressAr : selectedBranch.addressEn}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {selectedBranch.lat.toFixed(5)}, {selectedBranch.lng.toFixed(5)}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <EgyptMapSearchBar
                    locale={locale}
                    onSelect={handleSelectMapSearchResult}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">
                      {isAr
                        ? 'ابحث أعلاه أو انقر في أي مكان على خريطة مصر لتحديد نقطة الوصول.'
                        : 'Search above or click anywhere on the Egypt map below to place the mission pin.'}
                    </span>
                    <button
                      type="button"
                      onClick={handleUseCurrentLocationOnMap}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA]"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                      {isAr ? 'موقعي الحالي' : 'Use My Location'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        {isAr ? 'خط العرض (Latitude)' : 'Latitude'}
                      </label>
                      <input
                        type="number"
                        step="0.00001"
                        value={mapLat}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMapLat(v);
                          if (isInsideEgypt(v, mapLng)) {
                            const lbl = resolveEgyptPlaceLabel(v, mapLng);
                            setMapAddressEn(lbl.en);
                            setMapAddressAr(lbl.ar);
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        {isAr ? 'خط الطول (Longitude)' : 'Longitude'}
                      </label>
                      <input
                        type="number"
                        step="0.00001"
                        value={mapLng}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMapLng(v);
                          if (isInsideEgypt(mapLat, v)) {
                            const lbl = resolveEgyptPlaceLabel(mapLat, v);
                            setMapAddressEn(lbl.en);
                            setMapAddressAr(lbl.ar);
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        {isAr ? 'وصف الموقع (EN)' : 'Destination Label (EN)'}
                      </label>
                      <input
                        type="text"
                        value={mapAddressEn}
                        onChange={(e) => setMapAddressEn(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-[#0F4C81] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        {isAr ? 'وصف الموقع (AR)' : 'Destination Label (AR)'}
                      </label>
                      <input
                        type="text"
                        dir="rtl"
                        value={mapAddressAr}
                        onChange={(e) => setMapAddressAr(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-[#0F4C81] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Live Interactive Map Preview / Picker */}
              <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <div ref={pickerContainerRef} className="h-[230px] w-full" />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-1.5 text-[11px]">
                  <span
                    className={`font-semibold ${
                      insideEgypt ? 'text-[#15803D]' : 'text-[#B91C1C]'
                    }`}
                  >
                    {insideEgypt ? copy.withinGeofence : copy.outsideGeofence}
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {activeLat.toFixed(5)}, {activeLng.toFixed(5)} · {geofenceM} {copy.meters}
                  </span>
                </div>
              </div>
            </div>

            {/* Optional Mission Description */}
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {isAr ? 'ملاحظات أو وصف المهمة (اختياري)' : 'Mission Notes / Description (Optional)'}
              </label>
              <input
                type="text"
                value={isAr ? descriptionAr : descriptionEn}
                onChange={(e) =>
                  isAr ? setDescriptionAr(e.target.value) : setDescriptionEn(e.target.value)
                }
                placeholder={
                  isAr
                    ? 'تفاصيل إضافية عن الزيارة أو التسليم...'
                    : 'Additional details for this visit or delivery...'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={creating || !insideEgypt}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {creating
                  ? isAr
                    ? 'جاري الإنشاء...'
                    : 'Creating...'
                  : copy.newMission}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
