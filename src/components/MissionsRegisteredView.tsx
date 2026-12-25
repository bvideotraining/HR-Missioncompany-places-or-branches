import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Crosshair,
  FileSpreadsheet,
  MapPin,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppLocale,
  LiveEmployeeState,
  MissionPriority,
  MissionRecord,
  MissionStatus,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { PRIORITY_LABELS, STATUS_LABELS, formatDateTime, t } from '../i18n';
import { isInsideEgypt } from '../egyptGeo';
import {
  bulkDeleteMissions,
  bulkUpdateMissions,
  type BulkMissionPatch,
} from '../firestoreRepo';
import { exportMissionsRegisteredToXlsx } from '../exportMissionsXlsx';

interface MissionsRegisteredViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  missions: MissionRecord[];
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  livePositions: LiveEmployeeState[];
  onMissionsUpdated?: (nextMissions: MissionRecord[]) => void;
}

type SortKey =
  | 'referenceCode'
  | 'title'
  | 'status'
  | 'priority'
  | 'assignee'
  | 'category'
  | 'manager'
  | 'address'
  | 'geofenceRadiusM'
  | 'scheduledStartAt'
  | 'scheduledEndAt'
  | 'completedAt';

type SortDirection = 'asc' | 'desc';

const ALL_STATUSES: MissionStatus[] = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
];

const ALL_PRIORITIES: MissionPriority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];

const PRIORITY_RANK: Record<MissionPriority, number> = {
  LOW: 1,
  NORMAL: 2,
  HIGH: 3,
  URGENT: 4,
};

const STATUS_RANK: Record<MissionStatus, number> = {
  DRAFT: 1,
  PENDING_APPROVAL: 2,
  APPROVED: 3,
  EN_ROUTE: 4,
  ARRIVED: 5,
  IN_PROGRESS: 6,
  COMPLETED: 7,
  CANCELLED: 8,
  REJECTED: 9,
};

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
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

function getStatusColorClass(status: MissionStatus): string {
  switch (status) {
    case 'COMPLETED':
    case 'ARRIVED':
      return 'text-[#15803D]';
    case 'APPROVED':
    case 'EN_ROUTE':
    case 'IN_PROGRESS':
      return 'text-[#0F4C81]';
    case 'PENDING_APPROVAL':
      return 'text-[#B45309]';
    case 'CANCELLED':
    case 'REJECTED':
      return 'text-[#B91C1C]';
    default:
      return 'text-slate-600';
  }
}

function getPriorityColorClass(priority: MissionPriority): string {
  switch (priority) {
    case 'URGENT':
      return 'text-[#B91C1C] font-semibold';
    case 'HIGH':
      return 'text-[#B45309] font-semibold';
    case 'NORMAL':
      return 'text-slate-800';
    case 'LOW':
      return 'text-slate-500';
  }
}

interface MissionMapModalProps {
  mission: MissionRecord;
  locale: AppLocale;
  assignee?: UserRecord;
  manager?: UserRecord;
  category?: WorkerCategoryPolicy;
  livePos?: LiveEmployeeState;
  userMap: Map<string, UserRecord>;
  onClose: () => void;
}

function MissionMapModal({
  mission,
  locale,
  assignee,
  manager,
  category,
  livePos,
  userMap,
  onClose,
}: MissionMapModalProps) {
  const copy = t(locale);
  const isAr = locale === 'ar';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  const insideEgypt = isInsideEgypt(mission.destinationLat, mission.destinationLng);
  const distanceToDestM = livePos
    ? Math.round(
        haversineMeters(
          livePos.lat,
          livePos.lng,
          mission.destinationLat,
          mission.destinationLng
        )
      )
    : null;

  const fitMissionView = () => {
    const map = mapRef.current;
    if (!map) return;
    if (livePos) {
      const bounds = L.latLngBounds(
        [mission.destinationLat, mission.destinationLng],
        [livePos.lat, livePos.lng]
      );
      map.fitBounds(bounds, { padding: [52, 52], maxZoom: 15 });
    } else {
      map.setView([mission.destinationLat, mission.destinationLng], 14);
    }
  };

  const centerDestination = () => {
    mapRef.current?.flyTo([mission.destinationLat, mission.destinationLng], 15, {
      duration: 0.45,
    });
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const map = L.map(containerRef.current, {
      center: [mission.destinationLat, mission.destinationLng],
      zoom: 14,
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

    // Geofence circle
    L.circle([mission.destinationLat, mission.destinationLng], {
      radius: mission.geofenceRadiusM,
      color: '#0F4C81',
      weight: 2,
      fillColor: '#0F4C81',
      fillOpacity: 0.14,
    }).addTo(map);

    // Destination marker
    const destIcon = L.divIcon({
      className: 'fm-mission-dest-pin',
      html: `<div style="
        width:28px;
        height:28px;
        border-radius:9999px;
        background:#0F4C81;
        color:#FFFFFF;
        display:flex;
        align-items:center;
        justify-content:center;
        font-size:11px;
        font-weight:700;
        border:2px solid #FFFFFF;
        box-shadow:0 3px 10px rgba(15,23,42,0.32);
      ">M</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    L.marker([mission.destinationLat, mission.destinationLng], { icon: destIcon })
      .bindPopup(
        `<div style="font-size:12px;line-height:1.4"><strong>${mission.referenceCode}</strong><br/>${
          isAr ? mission.destinationAddressAr : mission.destinationAddressEn
        }<br/>${mission.destinationLat.toFixed(5)}, ${mission.destinationLng.toFixed(5)}</div>`
      )
      .addTo(map);

    // Live employee position if available
    if (livePos) {
      const empColor = livePos.isMockLocation ? '#B91C1C' : category?.colorHex ?? '#15803D';
      const initials = (assignee?.fullNameEn ?? 'EM')
        .split(' ')
        .slice(0, 2)
        .map((s) => s[0])
        .join('')
        .toUpperCase();

      const empIcon = L.divIcon({
        className: 'fm-mission-emp-pin',
        html: `<div style="
          width:28px;
          height:28px;
          border-radius:9999px;
          background:${empColor};
          color:#FFFFFF;
          display:flex;
          align-items:center;
          justify-content:center;
          font-size:10px;
          font-weight:700;
          border:2px solid #FFFFFF;
          box-shadow:0 3px 10px rgba(15,23,42,0.28);
        ">${initials}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      L.polyline(
        [
          [livePos.lat, livePos.lng],
          [mission.destinationLat, mission.destinationLng],
        ],
        {
          color: '#0F4C81',
          weight: 2.5,
          opacity: 0.8,
          dashArray: '6, 5',
        }
      ).addTo(map);

      L.marker([livePos.lat, livePos.lng], { icon: empIcon })
        .bindPopup(
          `<div style="font-size:12px;line-height:1.4"><strong>${
            isAr ? assignee?.fullNameAr ?? '' : assignee?.fullNameEn ?? ''
          }</strong><br/>${livePos.lat.toFixed(5)}, ${livePos.lng.toFixed(5)}</div>`
        )
        .addTo(map);

      const bounds = L.latLngBounds(
        [mission.destinationLat, mission.destinationLng],
        [livePos.lat, livePos.lng]
      );
      map.fitBounds(bounds, { padding: [52, 52], maxZoom: 15 });
    }

    mapRef.current = map;
    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 60);

    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
    };
  }, [mission, livePos, assignee, category, isAr]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-[#0F4C81] tabular-nums">
                {mission.referenceCode}
              </span>
              <span aria-hidden="true">·</span>
              <span className={`font-semibold ${getStatusColorClass(mission.status)}`}>
                {STATUS_LABELS[mission.status][locale]}
              </span>
              <span aria-hidden="true">·</span>
              <span className={getPriorityColorClass(mission.priority)}>
                {PRIORITY_LABELS[mission.priority][locale]}
              </span>
              <span aria-hidden="true">·</span>
              <span className={insideEgypt ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                {insideEgypt ? copy.withinGeofence : copy.outsideGeofence}
              </span>
            </div>
            <h3 className="mt-1 truncate text-base font-semibold text-slate-900">
              {isAr ? mission.titleAr : mission.titleEn}
            </h3>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label={isAr ? 'إغلاق الخريطة' : 'Close map'}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="grid flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12">
          {/* Interactive Map Canvas */}
          <div className="flex flex-col border-b border-slate-200 lg:col-span-8 lg:border-b-0 lg:border-e">
            <div ref={containerRef} className="h-[360px] w-full lg:h-[440px]" />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-slate-600 tabular-nums">
                <span className="font-mono">
                  {mission.destinationLat.toFixed(5)}, {mission.destinationLng.toFixed(5)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {isAr ? 'السياج الجغرافي' : 'Geofence'}: {mission.geofenceRadiusM} {copy.meters}
                </span>
                {distanceToDestM !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#0F4C81]">
                      {isAr ? 'المسافة الحالية للموظف' : 'Employee Distance'}:{' '}
                      {distanceToDestM >= 1000
                        ? `${(distanceToDestM / 1000).toFixed(2)} km`
                        : `${distanceToDestM} ${copy.meters}`}
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={centerDestination}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {isAr ? 'توسيط الوجهة' : 'Center Pin'}
                </button>
                {livePos && (
                  <button
                    type="button"
                    onClick={fitMissionView}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    {isAr ? 'إظهار المسار' : 'Fit Route'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Mission Specifications & History */}
          <div className="flex flex-col divide-y divide-slate-200 lg:col-span-4">
            <div className="space-y-2.5 p-4 text-xs">
              <div>
                <div className="text-[11px] font-medium text-slate-400">
                  {isAr ? 'عنوان الوجهة' : 'Destination Address'}
                </div>
                <div className="mt-0.5 text-slate-900">
                  {isAr ? mission.destinationAddressAr : mission.destinationAddressEn}
                </div>
              </div>

              {(isAr ? mission.descriptionAr : mission.descriptionEn) && (
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'الوصف' : 'Description'}
                  </div>
                  <div className="mt-0.5 text-slate-700">
                    {isAr ? mission.descriptionAr : mission.descriptionEn}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'الموظف المكلف' : 'Assignee'}
                  </div>
                  <div className="mt-0.5 font-medium text-slate-900">
                    {assignee
                      ? isAr
                        ? assignee.fullNameAr
                        : assignee.fullNameEn
                      : mission.employeeId}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {assignee?.employeeCode ?? '—'}
                    {category ? ` · ${isAr ? category.nameAr : category.nameEn}` : ''}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'المدير المباشر' : 'Direct Manager'}
                  </div>
                  <div className="mt-0.5 font-medium text-slate-900">
                    {manager
                      ? isAr
                        ? manager.fullNameAr
                        : manager.fullNameEn
                      : mission.managerId}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1 tabular-nums">
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'بداية الجدولة' : 'Scheduled Start'}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-700">
                    {formatDateTime(mission.scheduledStartAt, locale)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'نهاية الجدولة' : 'Scheduled End'}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-700">
                    {formatDateTime(mission.scheduledEndAt, locale)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'وقت البدء' : 'Started At'}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-700">
                    {mission.startedAt ? formatDateTime(mission.startedAt, locale) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-400">
                    {isAr ? 'وقت الإكمال' : 'Completed At'}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-700">
                    {mission.completedAt ? formatDateTime(mission.completedAt, locale) : '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* Transition History */}
            <div className="flex-1 overflow-y-auto p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {isAr ? 'سجل الحالات' : 'Status History'} ({mission.history.length})
              </div>
              {mission.history.length === 0 ? (
                <p className="mt-2 text-xs text-slate-400">
                  {isAr ? 'لا توجد انتقالات مسجلة.' : 'No transitions recorded.'}
                </p>
              ) : (
                <ul className="mt-2.5 space-y-2.5">
                  {mission.history.map((h, i) => {
                    const changer = userMap.get(h.changedBy);
                    return (
                      <li
                        key={`${h.createdAt}-${i}`}
                        className="border-s-2 border-slate-200 ps-2.5 text-xs"
                      >
                        <div className="font-medium text-slate-800">
                          {h.fromStatus ? `${STATUS_LABELS[h.fromStatus][locale]} → ` : ''}
                          {STATUS_LABELS[h.toStatus][locale]}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {changer
                            ? isAr
                              ? changer.fullNameAr
                              : changer.fullNameEn
                            : h.changedBy}
                          {' · '}
                          <span className="font-mono tabular-nums">
                            {formatDateTime(h.createdAt, locale)}
                          </span>
                        </div>
                        {h.reason && (
                          <div className="mt-0.5 text-[11px] text-slate-600">{h.reason}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function MissionsRegisteredView({
  locale,
  authUid,
  actor,
  missions,
  users,
  categories,
  livePositions,
  onMissionsUpdated,
}: MissionsRegisteredViewProps) {
  const copy = t(locale);
  const isAr = locale === 'ar';
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const canBulkEdit = isAdmin || actor.role === 'DIRECT_MANAGER';
  const canBulkDelete = isAdmin;
  const showSelection = canBulkEdit || canBulkDelete;

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | MissionStatus>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | MissionPriority>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | WorkerCategoryCode>('ALL');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('ALL');

  const [sortKey, setSortKey] = useState<SortKey>('scheduledStartAt');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');

  const [selectedMapMission, setSelectedMapMission] = useState<MissionRecord | null>(null);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Bulk selection, edit, and delete state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const [bulkStatus, setBulkStatus] = useState<'' | MissionStatus>('');
  const [bulkPriority, setBulkPriority] = useState<'' | MissionPriority>('');
  const [bulkGeofenceEnabled, setBulkGeofenceEnabled] = useState(false);
  const [bulkGeofenceValue, setBulkGeofenceValue] = useState<number>(150);
  const [bulkAssigneeId, setBulkAssigneeId] = useState<string>('');
  const [bulkReason, setBulkReason] = useState<string>('');

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);
  const livePosMap = useMemo(
    () => new Map(livePositions.map((p) => [p.employeeId, p])),
    [livePositions]
  );

  // Distinct assignees present in registered missions
  const assigneeOptions = useMemo(() => {
    const ids = Array.from(new Set(missions.map((m) => m.employeeId)));
    return ids
      .map((id) => {
        const u = userMap.get(id);
        return {
          id,
          label: u
            ? `${isAr ? u.fullNameAr : u.fullNameEn} (${u.employeeCode})`
            : id,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label, locale));
  }, [missions, userMap, isAr, locale]);

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    statusFilter !== 'ALL' ||
    priorityFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    assigneeFilter !== 'ALL';

  const handleResetFilters = () => {
    setSearchQuery('');
    setStatusFilter('ALL');
    setPriorityFilter('ALL');
    setCategoryFilter('ALL');
    setAssigneeFilter('ALL');
  };

  const handleToggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(
        key === 'scheduledStartAt' ||
          key === 'scheduledEndAt' ||
          key === 'completedAt' ||
          key === 'priority'
          ? 'desc'
          : 'asc'
      );
    }
  };

  const filteredAndSortedRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = missions.filter((m) => {
      if (statusFilter !== 'ALL' && m.status !== statusFilter) return false;
      if (priorityFilter !== 'ALL' && m.priority !== priorityFilter) return false;
      if (assigneeFilter !== 'ALL' && m.employeeId !== assigneeFilter) return false;

      const emp = userMap.get(m.employeeId);
      if (categoryFilter !== 'ALL' && emp?.workerCategory !== categoryFilter) {
        return false;
      }

      if (q) {
        const mgr = userMap.get(m.managerId);
        const haystack = [
          m.referenceCode,
          m.titleEn,
          m.titleAr,
          m.descriptionEn,
          m.descriptionAr,
          m.destinationAddressEn,
          m.destinationAddressAr,
          emp?.fullNameEn ?? '',
          emp?.fullNameAr ?? '',
          emp?.employeeCode ?? '',
          mgr?.fullNameEn ?? '',
          mgr?.fullNameAr ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    const factor = sortDir === 'asc' ? 1 : -1;

    return [...filtered].sort((a, b) => {
      const empA = userMap.get(a.employeeId);
      const empB = userMap.get(b.employeeId);
      const mgrA = userMap.get(a.managerId);
      const mgrB = userMap.get(b.managerId);
      const catA = empA ? catMap.get(empA.workerCategory) : undefined;
      const catB = empB ? catMap.get(empB.workerCategory) : undefined;

      let cmp = 0;
      switch (sortKey) {
        case 'referenceCode':
          cmp = a.referenceCode.localeCompare(b.referenceCode);
          break;
        case 'title':
          cmp = (isAr ? a.titleAr : a.titleEn).localeCompare(
            isAr ? b.titleAr : b.titleEn,
            locale
          );
          break;
        case 'status':
          cmp = STATUS_RANK[a.status] - STATUS_RANK[b.status];
          break;
        case 'priority':
          cmp = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
          break;
        case 'assignee':
          cmp = (isAr ? empA?.fullNameAr ?? a.employeeId : empA?.fullNameEn ?? a.employeeId).localeCompare(
            isAr ? empB?.fullNameAr ?? b.employeeId : empB?.fullNameEn ?? b.employeeId,
            locale
          );
          break;
        case 'category':
          cmp = (isAr ? catA?.nameAr ?? '' : catA?.nameEn ?? '').localeCompare(
            isAr ? catB?.nameAr ?? '' : catB?.nameEn ?? '',
            locale
          );
          break;
        case 'manager':
          cmp = (isAr ? mgrA?.fullNameAr ?? a.managerId : mgrA?.fullNameEn ?? a.managerId).localeCompare(
            isAr ? mgrB?.fullNameAr ?? b.managerId : mgrB?.fullNameEn ?? b.managerId,
            locale
          );
          break;
        case 'address':
          cmp = (isAr ? a.destinationAddressAr : a.destinationAddressEn).localeCompare(
            isAr ? b.destinationAddressAr : b.destinationAddressEn,
            locale
          );
          break;
        case 'geofenceRadiusM':
          cmp = a.geofenceRadiusM - b.geofenceRadiusM;
          break;
        case 'scheduledStartAt':
          cmp = (a.scheduledStartAt || '').localeCompare(b.scheduledStartAt || '');
          break;
        case 'scheduledEndAt':
          cmp = (a.scheduledEndAt || '').localeCompare(b.scheduledEndAt || '');
          break;
        case 'completedAt':
          cmp = (a.completedAt || '').localeCompare(b.completedAt || '');
          break;
      }

      if (cmp === 0) {
        return a.referenceCode.localeCompare(b.referenceCode);
      }
      return cmp * factor;
    });
  }, [
    missions,
    searchQuery,
    statusFilter,
    priorityFilter,
    categoryFilter,
    assigneeFilter,
    sortKey,
    sortDir,
    userMap,
    catMap,
    isAr,
    locale,
  ]);

  // Prune any selected IDs that no longer exist in missions
  useEffect(() => {
    const validIds = new Set(missions.map((m) => m.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [missions]);

  const selectedMissions = useMemo(
    () => missions.filter((m) => selectedIds.has(m.id)),
    [missions, selectedIds]
  );

  const visibleIds = useMemo(
    () => filteredAndSortedRows.map((m) => m.id),
    [filteredAndSortedRows]
  );

  const visibleSelectedCount = useMemo(
    () => visibleIds.filter((id) => selectedIds.has(id)).length,
    [visibleIds, selectedIds]
  );

  const allVisibleSelected =
    visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleIds.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleSelectOne = (missionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(missionId)) {
        next.delete(missionId);
      } else {
        next.add(missionId);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  };

  const openBulkEditModal = () => {
    setBulkStatus('');
    setBulkPriority('');
    setBulkGeofenceEnabled(false);
    setBulkGeofenceValue(150);
    setBulkAssigneeId('');
    setBulkReason('');
    setBulkFeedback(null);
    setBulkEditOpen(true);
  };

  const terminalSelectedCount = useMemo(
    () =>
      selectedMissions.filter(
        (m) =>
          m.status === 'COMPLETED' ||
          m.status === 'CANCELLED' ||
          m.status === 'REJECTED'
      ).length,
    [selectedMissions]
  );

  const hasBulkPatchChanges =
    bulkStatus !== '' ||
    bulkPriority !== '' ||
    bulkGeofenceEnabled ||
    (isAdmin && bulkAssigneeId !== '');

  const handleConfirmBulkEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasBulkPatchChanges || selectedMissions.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkFeedback(null);
    try {
      const patch: BulkMissionPatch = {};
      if (bulkStatus) patch.status = bulkStatus;
      if (bulkPriority) patch.priority = bulkPriority;
      if (bulkGeofenceEnabled) patch.geofenceRadiusM = bulkGeofenceValue;
      if (isAdmin && bulkAssigneeId) {
        patch.employeeId = bulkAssigneeId;
        const emp = userMap.get(bulkAssigneeId);
        if (emp?.managerId) {
          patch.managerId = emp.managerId;
        }
      }
      if (bulkReason.trim()) patch.reason = bulkReason.trim();

      const { updated, skippedCount } = await bulkUpdateMissions(
        authUid,
        actor,
        selectedMissions,
        patch
      );

      if (updated.length > 0 && onMissionsUpdated) {
        const updatedMap = new Map(updated.map((m) => [m.id, m]));
        onMissionsUpdated(missions.map((m) => updatedMap.get(m.id) ?? m));
      }

      setBulkEditOpen(false);
      setSelectedIds(new Set());
      setBulkFeedback({
        kind: updated.length > 0 ? 'success' : 'error',
        message:
          updated.length > 0
            ? isAr
              ? `تم تحديث ${updated.length} مهمة بنجاح${skippedCount > 0 ? ` (تم تخطي ${skippedCount} مهمة مكتملة أو خارج النطاق)` : ''}.`
              : `Updated ${updated.length} mission(s)${skippedCount > 0 ? ` (${skippedCount} terminal or out-of-scope skipped)` : ''}.`
            : isAr
              ? 'لم يتم تحديث أي مهمة لأن السجلات المحددة مغلقة أو خارج نطاق صلاحيتك.'
              : 'No missions were updated because the selected records are terminal or outside your scope.',
      });
    } catch (err) {
      setBulkFeedback({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر تنفيذ التعديل الجماعي.'
              : 'Bulk update failed.',
      });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (!canBulkDelete || selectedMissions.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkFeedback(null);
    try {
      const { deletedIds } = await bulkDeleteMissions(authUid, actor, selectedMissions);
      const deletedSet = new Set(deletedIds);
      if (onMissionsUpdated) {
        onMissionsUpdated(missions.filter((m) => !deletedSet.has(m.id)));
      }
      setBulkDeleteOpen(false);
      setSelectedIds(new Set());
      if (selectedMapMission && deletedSet.has(selectedMapMission.id)) {
        setSelectedMapMission(null);
      }
      setBulkFeedback({
        kind: 'success',
        message: isAr
          ? `تم حذف ${deletedIds.length} مهمة ومساراتها بنجاح.`
          : `Deleted ${deletedIds.length} mission(s) and their route trails.`,
      });
    } catch (err) {
      setBulkFeedback({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر حذف المهام المحددة.'
              : 'Bulk delete failed.',
      });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportXlsx = async () => {
    if (filteredAndSortedRows.length === 0 || exportingXlsx) return;
    setExportError(null);
    setExportingXlsx(true);
    try {
      await exportMissionsRegisteredToXlsx({
        rows: filteredAndSortedRows,
        locale,
        userMap,
        catMap,
      });
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تصدير ملف Excel للمهام.'
            : 'Failed to export missions Excel workbook.'
      );
    } finally {
      setExportingXlsx(false);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 shrink-0 text-slate-400" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 shrink-0 text-[#0F4C81]" />
    ) : (
      <ArrowDown className="h-3 w-3 shrink-0 text-[#0F4C81]" />
    );
  };

  const renderSortableHeader = (key: SortKey, label: string, alignRight = false) => (
    <th className="whitespace-nowrap border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-600">
      <button
        type="button"
        onClick={() => handleToggleSort(key)}
        className={`flex w-full items-center gap-1.5 transition-colors hover:text-[#0F4C81] ${
          alignRight ? 'justify-end' : 'justify-start'
        }`}
      >
        <span>{label}</span>
        {renderSortIcon(key)}
      </button>
    </th>
  );

  return (
    <div className="space-y-4">
      {/* Toolbar: Search, Multi-Filters, Row Count, Export XLSX */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            {/* Search Input */}
            <div className="relative min-w-[220px] flex-1 sm:max-w-[280px]">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isAr
                    ? 'بحث بالكود، العنوان، الموظف، الموقع...'
                    : 'Search ref, title, employee, address...'
                }
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pe-3 ps-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | MissionStatus)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              aria-label={isAr ? 'تصفية بالحالة' : 'Filter by status'}
            >
              <option value="ALL">{isAr ? 'جميع الحالات' : 'All Statuses'}</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_LABELS[st][locale]}
                </option>
              ))}
            </select>

            {/* Priority Filter */}
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'ALL' | MissionPriority)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              aria-label={isAr ? 'تصفية بالأولوية' : 'Filter by priority'}
            >
              <option value="ALL">{isAr ? 'جميع الأولويات' : 'All Priorities'}</option>
              {ALL_PRIORITIES.map((pr) => (
                <option key={pr} value={pr}>
                  {PRIORITY_LABELS[pr][locale]}
                </option>
              ))}
            </select>

            {/* Worker Category Filter */}
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | WorkerCategoryCode)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              aria-label={copy.allCategories}
            >
              <option value="ALL">{copy.allCategories}</option>
              {categories.map((c) => (
                <option key={c.code} value={c.code}>
                  {isAr ? c.nameAr : c.nameEn}
                </option>
              ))}
            </select>

            {/* Assignee Filter */}
            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="max-w-[200px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              aria-label={isAr ? 'تصفية بالموظف' : 'Filter by assignee'}
            >
              <option value="ALL">{isAr ? 'جميع الموظفين' : 'All Assignees'}</option>
              {assigneeOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3 w-3" />
                {isAr ? 'إعادة ضبط' : 'Reset'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <span className="whitespace-nowrap font-mono text-xs text-slate-500 tabular-nums">
              {filteredAndSortedRows.length} / {missions.length}{' '}
              {isAr ? 'مهمة' : 'missions'}
            </span>

            <button
              type="button"
              disabled={filteredAndSortedRows.length === 0 || exportingXlsx}
              onClick={handleExportXlsx}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {exportingXlsx
                ? isAr
                  ? 'جاري التصدير...'
                  : 'Exporting...'
                : isAr
                  ? `تصدير XLSX (${filteredAndSortedRows.length})`
                  : `Export XLSX (${filteredAndSortedRows.length})`}
            </button>
          </div>
        </div>
      </div>

      {exportError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-[#B91C1C]">
          {exportError}
        </div>
      )}

      {bulkFeedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs font-medium ${
            bulkFeedback.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-[#15803D]'
              : 'border-red-200 bg-red-50 text-[#B91C1C]'
          }`}
        >
          <span>{bulkFeedback.message}</span>
          <button
            type="button"
            onClick={() => setBulkFeedback(null)}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label={isAr ? 'إغلاق التنبيه' : 'Dismiss notice'}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Contextual Bulk Action Bar */}
      {showSelection && selectedMissions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#0F4C81]/30 bg-[#EDF4FA] px-4 py-2.5 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-[#0F4C81] tabular-nums">
              {isAr
                ? `تم تحديد ${selectedMissions.length} مهمة`
                : `${selectedMissions.length} mission${selectedMissions.length === 1 ? '' : 's'} selected`}
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="font-medium text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
            >
              {isAr ? 'إلغاء التحديد' : 'Clear selection'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canBulkEdit && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={openBulkEditModal}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-50"
              >
                <Pencil className="h-3.5 w-3.5" />
                {isAr ? 'تعديل جماعي' : 'Bulk Edit'}
              </button>
            )}
            {canBulkDelete && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setBulkFeedback(null);
                  setBulkDeleteOpen(true);
                }}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-[#B91C1C] transition-colors hover:bg-red-50 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {isAr ? 'حذف المحدد' : 'Delete Selected'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Spreadsheet / Sheet-Style Grid View */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="max-h-[640px] overflow-auto">
          <table className="w-full border-collapse text-start text-xs">
            <thead className="sticky top-0 z-20 shadow-[0_1px_0_0_#E2E8F0]">
              <tr>
                {showSelection && (
                  <th className="sticky start-0 z-30 w-10 whitespace-nowrap border border-slate-200 bg-slate-100 px-2.5 py-2.5 text-center">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label={isAr ? 'تحديد الكل' : 'Select all visible missions'}
                      className="h-3.5 w-3.5 cursor-pointer rounded border-slate-300 text-[#0F4C81] focus:ring-[#0F4C81]"
                    />
                  </th>
                )}
                <th
                  className={`${
                    showSelection ? 'sticky start-10 z-30' : 'sticky start-0 z-30'
                  } w-10 whitespace-nowrap border border-slate-200 bg-slate-100 px-2.5 py-2.5 text-center font-mono text-[11px] font-semibold text-slate-500`}
                >
                  #
                </th>
                {renderSortableHeader('referenceCode', isAr ? 'المرجع' : 'Ref Code')}
                {renderSortableHeader('title', isAr ? 'عنوان المهمة' : 'Mission Title')}
                {renderSortableHeader('status', isAr ? 'الحالة' : 'Status')}
                {renderSortableHeader('priority', isAr ? 'الأولوية' : 'Priority')}
                {renderSortableHeader('assignee', isAr ? 'الموظف المكلف' : 'Assignee')}
                {renderSortableHeader('category', isAr ? 'الفئة' : 'Category')}
                {renderSortableHeader('manager', isAr ? 'المدير المباشر' : 'Manager')}
                {renderSortableHeader('address', isAr ? 'عنوان الوجهة' : 'Destination Address')}
                <th className="whitespace-nowrap border border-slate-200 bg-slate-50 px-3 py-2.5 text-start text-xs font-semibold text-slate-600">
                  {copy.coordinates}
                </th>
                {renderSortableHeader(
                  'geofenceRadiusM',
                  isAr ? 'السياج (م)' : 'Geofence (m)',
                  true
                )}
                {renderSortableHeader('scheduledStartAt', isAr ? 'بداية الجدولة' : 'Scheduled Start')}
                {renderSortableHeader('scheduledEndAt', isAr ? 'نهاية الجدولة' : 'Scheduled End')}
                {renderSortableHeader('completedAt', isAr ? 'الإكمال' : 'Completed At')}
                <th className="sticky end-0 z-30 whitespace-nowrap border border-slate-200 bg-slate-100 px-3 py-2.5 text-center text-xs font-semibold text-slate-700">
                  {isAr ? 'الخريطة' : 'Map'}
                </th>
              </tr>
            </thead>

            <tbody>
              {filteredAndSortedRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={showSelection ? 16 : 15}
                    className="border border-slate-200 px-4 py-12 text-center text-xs text-slate-500"
                  >
                    <div>{copy.noData}</div>
                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={handleResetFilters}
                        className="mt-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {isAr ? 'مسح عوامل التصفية' : 'Clear Filters'}
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredAndSortedRows.map((m, idx) => {
                  const emp = userMap.get(m.employeeId);
                  const mgr = userMap.get(m.managerId);
                  const cat = emp ? catMap.get(emp.workerCategory) : undefined;
                  const insideEgypt = isInsideEgypt(m.destinationLat, m.destinationLng);
                  const isSelected = selectedIds.has(m.id);

                  return (
                    <tr
                      key={m.id}
                      className={`group ${
                        isSelected ? 'bg-[#EDF4FA]/65' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      {showSelection && (
                        <td
                          className={`sticky start-0 z-10 border border-slate-200 px-2.5 py-2 text-center ${
                            isSelected ? 'bg-[#EDF4FA]' : 'bg-slate-50 group-hover:bg-slate-100'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOne(m.id)}
                            aria-label={`${isAr ? 'تحديد المهمة' : 'Select mission'} ${m.referenceCode}`}
                            className="h-3.5 w-3.5 cursor-pointer rounded border-slate-300 text-[#0F4C81] focus:ring-[#0F4C81]"
                          />
                        </td>
                      )}
                      <td
                        className={`${
                          showSelection ? 'sticky start-10 z-10' : 'sticky start-0 z-10'
                        } border border-slate-200 px-2.5 py-2 text-center font-mono text-[11px] text-slate-500 tabular-nums ${
                          isSelected ? 'bg-[#EDF4FA]' : 'bg-slate-50 group-hover:bg-slate-100'
                        }`}
                      >
                        {idx + 1}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 font-mono font-semibold text-[#0F4C81] tabular-nums">
                        {m.referenceCode}
                      </td>
                      <td
                        className="max-w-[240px] truncate border border-slate-200 px-3 py-2 font-medium text-slate-900"
                        title={isAr ? m.titleAr : m.titleEn}
                      >
                        {isAr ? m.titleAr : m.titleEn}
                      </td>
                      <td
                        className={`whitespace-nowrap border border-slate-200 px-3 py-2 font-medium ${getStatusColorClass(
                          m.status
                        )}`}
                      >
                        {STATUS_LABELS[m.status][locale]}
                      </td>
                      <td
                        className={`whitespace-nowrap border border-slate-200 px-3 py-2 ${getPriorityColorClass(
                          m.priority
                        )}`}
                      >
                        {PRIORITY_LABELS[m.priority][locale]}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 text-slate-800">
                        <span>
                          {emp ? (isAr ? emp.fullNameAr : emp.fullNameEn) : m.employeeId}
                        </span>
                        {emp?.employeeCode && (
                          <span className="ms-1.5 font-mono text-[11px] text-slate-400">
                            {emp.employeeCode}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 text-slate-600">
                        {cat ? (isAr ? cat.nameAr : cat.nameEn) : emp?.workerCategory ?? '—'}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 text-slate-700">
                        {mgr ? (isAr ? mgr.fullNameAr : mgr.fullNameEn) : m.managerId}
                      </td>
                      <td
                        className="max-w-[240px] truncate border border-slate-200 px-3 py-2 text-slate-700"
                        title={isAr ? m.destinationAddressAr : m.destinationAddressEn}
                      >
                        {isAr ? m.destinationAddressAr : m.destinationAddressEn}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                        <span>
                          {m.destinationLat.toFixed(4)}, {m.destinationLng.toFixed(4)}
                        </span>
                        {!insideEgypt && (
                          <span className="ms-1.5 font-sans text-[#B91C1C]">
                            ({copy.outsideGeofence})
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 text-end font-mono text-slate-700 tabular-nums">
                        {m.geofenceRadiusM}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                        {formatDateTime(m.scheduledStartAt, locale)}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                        {formatDateTime(m.scheduledEndAt, locale)}
                      </td>
                      <td className="whitespace-nowrap border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-600 tabular-nums">
                        {m.completedAt ? formatDateTime(m.completedAt, locale) : '—'}
                      </td>
                      <td className="sticky end-0 z-10 whitespace-nowrap border border-slate-200 bg-white px-2.5 py-1.5 text-center group-hover:bg-[#F8FAFC]">
                        <button
                          type="button"
                          onClick={() => setSelectedMapMission(m)}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F4C81] transition-colors hover:border-[#0F4C81] hover:bg-[#EDF4FA]"
                        >
                          <MapPin className="h-3 w-3" />
                          {isAr ? 'عرض الخريطة' : 'View Map'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bulk Edit Modal */}
      {bulkEditOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          onClick={() => !bulkBusy && setBulkEditOpen(false)}
        >
          <form
            onSubmit={handleConfirmBulkEdit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {isAr
                    ? `تعديل جماعي (${selectedMissions.length} مهمة)`
                    : `Bulk Edit (${selectedMissions.length} missions)`}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {isAr
                    ? 'اختر الحقول التي ترغب في تحديثها فقط؛ الحقول المتروكة دون تغيير لن تتأثر.'
                    : 'Only selected fields will be updated; untouched fields remain unchanged.'}
                </p>
              </div>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkEditOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!isAdmin && terminalSelectedCount > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  {isAr
                    ? `سيتم تخطي ${terminalSelectedCount} مهمة مكتملة/ملغاة/مرفوضة لأن تعديلها مقصور على المشرف العام.`
                    : `${terminalSelectedCount} completed/cancelled/rejected mission(s) will be skipped (Super Admin only).`}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'الحالة' : 'Status'}
                </label>
                <select
                  value={bulkStatus}
                  onChange={(e) => setBulkStatus(e.target.value as '' | MissionStatus)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">{isAr ? '— بدون تغيير —' : '— No change —'}</option>
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {STATUS_LABELS[st][locale]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'الأولوية' : 'Priority'}
                </label>
                <select
                  value={bulkPriority}
                  onChange={(e) => setBulkPriority(e.target.value as '' | MissionPriority)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">{isAr ? '— بدون تغيير —' : '— No change —'}</option>
                  {ALL_PRIORITIES.map((pr) => (
                    <option key={pr} value={pr}>
                      {PRIORITY_LABELS[pr][locale]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {isAdmin && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'إعادة تعيين الموظف المكلف' : 'Reassign Assignee'}
                </label>
                <select
                  value={bulkAssigneeId}
                  onChange={(e) => setBulkAssigneeId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">{isAr ? '— بدون تغيير —' : '— No change —'}</option>
                  {users
                    .filter((u) => u.status === 'ACTIVE')
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {isAr ? u.fullNameAr : u.fullNameEn} ({u.employeeCode})
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={bulkGeofenceEnabled}
                  onChange={(e) => setBulkGeofenceEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-[#0F4C81]"
                />
                {isAr ? 'تحديث نطاق السياج الجغرافي (متر)' : 'Update Geofence Radius (meters)'}
              </label>
              {bulkGeofenceEnabled && (
                <input
                  type="number"
                  min={25}
                  max={5000}
                  value={bulkGeofenceValue}
                  onChange={(e) => setBulkGeofenceValue(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              )}
            </div>

            {bulkStatus && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {isAr ? 'ملاحظة سجل الحالة (اختياري)' : 'Status History Note (Optional)'}
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={bulkReason}
                  onChange={(e) => setBulkReason(e.target.value)}
                  placeholder={
                    isAr ? 'سبب التحديث الجماعي...' : 'Reason for bulk status change...'
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkEditOpen(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={!hasBulkPatchChanges || bulkBusy}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {bulkBusy
                  ? isAr
                    ? 'جاري التحديث...'
                    : 'Applying...'
                  : isAr
                    ? `تطبيق التعديلات (${selectedMissions.length})`
                    : `Apply Changes (${selectedMissions.length})`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {bulkDeleteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          onClick={() => !bulkBusy && setBulkDeleteOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-50 text-[#B91C1C]">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {isAr
                    ? `حذف ${selectedMissions.length} مهمة نهائياً؟`
                    : `Delete ${selectedMissions.length} mission(s) permanently?`}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {isAr
                    ? 'سيتم حذف سجلات المهام المحددة مع مسارات GPS الخاصة بها ولا يمكن التراجع عن هذا الإجراء.'
                    : 'This permanently deletes the selected mission records and their GPS route history trails. This action cannot be undone.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-700">
              {selectedMissions.slice(0, 6).map((m) => (
                <span
                  key={m.id}
                  className="rounded border border-slate-200 bg-white px-2 py-0.5"
                >
                  {m.referenceCode}
                </span>
              ))}
              {selectedMissions.length > 6 && (
                <span className="px-1 py-0.5 text-slate-500">
                  +{selectedMissions.length - 6} {isAr ? 'أخرى' : 'more'}
                </span>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkDeleteOpen(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copy.cancel}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleConfirmBulkDelete()}
                className="rounded-lg bg-[#B91C1C] px-4 py-2 text-xs font-medium text-white hover:bg-[#991B1B] disabled:opacity-50"
              >
                {bulkBusy
                  ? isAr
                    ? 'جاري الحذف...'
                    : 'Deleting...'
                  : isAr
                    ? `تأكيد الحذف (${selectedMissions.length})`
                    : `Delete ${selectedMissions.length} Mission(s)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mission Map Modal */}
      {selectedMapMission && (
        <MissionMapModal
          mission={selectedMapMission}
          locale={locale}
          assignee={userMap.get(selectedMapMission.employeeId)}
          manager={userMap.get(selectedMapMission.managerId)}
          category={(() => {
            const emp = userMap.get(selectedMapMission.employeeId);
            return emp ? catMap.get(emp.workerCategory) : undefined;
          })()}
          livePos={livePosMap.get(selectedMapMission.employeeId)}
          userMap={userMap}
          onClose={() => setSelectedMapMission(null)}
        />
      )}
    </div>
  );
}
