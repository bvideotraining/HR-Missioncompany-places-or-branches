import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Briefcase,
  Building2,
  Check,
  Clock,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  AppBrandingConfig,
  AppLocale,
  BranchRecord,
  BranchSiteType,
  DepartmentRecord,
  DirectorySyncSnapshot,
  JobTitleRecord,
  PermissionRecord,
  PermissionScope,
  RoleDefinition,
  RolePermissionBinding,
  ShiftScheduleRecord,
  ShiftTargetType,
  UserRecord,
  UserStatus,
  WeekDayCode,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import {
  adminCreateRole,
  adminCreateUser,
  adminDeleteBranch,
  adminDeleteDepartment,
  adminDeleteJobTitle,
  adminDeletePermission,
  adminDeleteRole,
  adminDeleteShiftSchedule,
  adminDeleteUser,
  adminSaveBranch,
  adminSaveDepartment,
  adminSaveJobTitle,
  adminSavePermission,
  adminSaveShiftSchedule,
  adminSeedDefaultBranches,
  adminSeedDefaultDepartments,
  adminSeedDefaultJobTitles,
  adminSeedDefaultShiftSchedules,
  adminSetRegistrationEnabled,
  adminSetUserManagerRole,
  adminUpdateRole,
  adminUpdateUser,
  decidePendingUser,
} from '../firestoreRepo';
import {
  DEFAULT_BRANCHES,
  DEFAULT_DEPARTMENTS,
  DEFAULT_JOB_TITLES,
  DEFAULT_SHIFT_SCHEDULES,
} from '../seedData';
import {
  DEFAULT_CAIRO_COORDS,
  EGYPT_BOUNDS,
  isInsideEgypt,
  resolveEgyptPlaceLabel,
} from '../egyptGeo';
import { EgyptMapSearchBar } from './EgyptMapSearchBar';
import { BrandingSettingsPanel } from './BrandingSettingsPanel';
import { getRoleLabel, t } from '../i18n';

const BRANCH_SITE_TYPES: Array<{ value: BranchSiteType; en: string; ar: string }> = [
  { value: 'HQ', en: 'HQ', ar: 'مقر رئيسي' },
  { value: 'BRANCH', en: 'Branch', ar: 'فرع' },
  { value: 'SITE', en: 'Field Site', ar: 'موقع ميداني' },
  { value: 'WAREHOUSE', en: 'Warehouse', ar: 'مخزن' },
  { value: 'PROJECT', en: 'Project Site', ar: 'موقع مشروع' },
];

const WEEK_DAY_OPTIONS: Array<{ code: WeekDayCode; en: string; ar: string }> = [
  { code: 'SUN', en: 'Sun', ar: 'أحد' },
  { code: 'MON', en: 'Mon', ar: 'إثن' },
  { code: 'TUE', en: 'Tue', ar: 'ثلا' },
  { code: 'WED', en: 'Wed', ar: 'أرب' },
  { code: 'THU', en: 'Thu', ar: 'خمي' },
  { code: 'FRI', en: 'Fri', ar: 'جمع' },
  { code: 'SAT', en: 'Sat', ar: 'سبت' },
];

const DEFAULT_WORK_DAYS: WeekDayCode[] = ['SUN', 'MON', 'TUE', 'WED', 'THU'];

function getSiteTypeLabel(type: BranchSiteType | null | undefined, locale: AppLocale): string {
  const found = BRANCH_SITE_TYPES.find((tItem) => tItem.value === (type ?? 'BRANCH'));
  if (!found) return locale === 'ar' ? 'فرع' : 'Branch';
  return locale === 'ar' ? found.ar : found.en;
}

interface AdminSectionViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  users: UserRecord[];
  roles: RoleDefinition[];
  permissions: PermissionRecord[];
  categories: WorkerCategoryPolicy[];
  branches: BranchRecord[];
  departments: DepartmentRecord[];
  jobTitles: JobTitleRecord[];
  shiftSchedules: ShiftScheduleRecord[];
  branding: AppBrandingConfig;
  onBrandingChange: (next: AppBrandingConfig) => void;
  registrationEnabled: boolean;
  onRefresh: () => void | Promise<void>;
  onSyncDirectory: () => Promise<DirectorySyncSnapshot>;
  syncingDirectory: boolean;
  lastSyncedAt: string | null;
}

type AdminTab =
  | 'users'
  | 'departments'
  | 'managers'
  | 'jobTitles'
  | 'roles'
  | 'permissions'
  | 'branches'
  | 'shifts'
  | 'branding';

interface ConfirmDeleteState {
  kind: 'user' | 'role' | 'permission' | 'branch' | 'department' | 'jobTitle' | 'shift';
  id: string;
  label: string;
}

export function AdminSectionView({
  locale,
  authUid,
  actor,
  users,
  roles,
  permissions,
  categories,
  branches,
  departments,
  jobTitles,
  shiftSchedules,
  branding,
  onBrandingChange,
  registrationEnabled,
  onRefresh,
  onSyncDirectory,
  syncingDirectory,
  lastSyncedAt,
}: AdminSectionViewProps) {
  const copy = t(locale);
  const [tab, setTab] = useState<AdminTab>('users');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [savingModal, setSavingModal] = useState(false);
  const [togglingReg, setTogglingReg] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteState | null>(null);
  const [deleting, setDeleting] = useState(false);

  // User modal state
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [showUserPassword, setShowUserPassword] = useState(false);
  const [uForm, setUForm] = useState({
    fullNameEn: '',
    fullNameAr: '',
    username: '',
    password: '',
    employeeCode: '',
    mobileNumber: '+2010',
    email: '',
    role: 'EMPLOYEE',
    workerCategory: 'WHITE_COLLAR' as WorkerCategoryCode,
    status: 'ACTIVE' as UserStatus,
    departmentCode: 'FIELD_OPS',
    jobTitleId: '',
    managerId: '',
    preferredLocale: 'en' as AppLocale,
    customPermissions: [] as string[],
  });

  // Role selection & editing state
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0]?.id ?? '');
  const [roleDraftNameEn, setRoleDraftNameEn] = useState<string>('');
  const [roleDraftNameAr, setRoleDraftNameAr] = useState<string>('');
  const [roleDraftLevel, setRoleDraftLevel] = useState<number>(50);
  const [roleDraftPerms, setRoleDraftPerms] = useState<RolePermissionBinding[]>([]);
  const [roleDirtyId, setRoleDirtyId] = useState<string | null>(null);

  // Create Role modal
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState({
    code: '',
    nameEn: '',
    nameAr: '',
    hierarchyLevel: 30,
  });

  // Permission modal state
  const [domainFilter, setDomainFilter] = useState<string>('ALL');
  const [permModalOpen, setPermModalOpen] = useState(false);
  const [editingPerm, setEditingPerm] = useState<PermissionRecord | null>(null);
  const [permForm, setPermForm] = useState({
    code: '',
    domain: 'operations',
    nameEn: '',
    nameAr: '',
    descriptionEn: '',
    descriptionAr: '',
  });

  // Branch modal & map picker state
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchRecord | null>(null);
  const [importingBranches, setImportingBranches] = useState(false);
  const [branchForm, setBranchForm] = useState<{
    code: string;
    nameEn: string;
    nameAr: string;
    siteType: BranchSiteType;
    cityEn: string;
    cityAr: string;
    addressEn: string;
    addressAr: string;
    lat: number;
    lng: number;
    geofenceRadiusM: number;
    isActive: boolean;
  }>({
    code: '',
    nameEn: '',
    nameAr: '',
    siteType: 'BRANCH',
    cityEn: '',
    cityAr: '',
    addressEn: '',
    addressAr: '',
    lat: DEFAULT_CAIRO_COORDS.lat,
    lng: DEFAULT_CAIRO_COORDS.lng,
    geofenceRadiusM: 150,
    isActive: true,
  });
  const branchMapContainerRef = useRef<HTMLDivElement | null>(null);
  const branchMapRef = useRef<L.Map | null>(null);
  const branchMarkerRef = useRef<L.CircleMarker | null>(null);
  const branchCircleRef = useRef<L.Circle | null>(null);

  // Department modal state
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<DepartmentRecord | null>(null);
  const [importingDepts, setImportingDepts] = useState(false);
  const [deptForm, setDeptForm] = useState<{
    code: string;
    nameEn: string;
    nameAr: string;
    managerId: string;
    isActive: boolean;
  }>({
    code: '',
    nameEn: '',
    nameAr: '',
    managerId: '',
    isActive: true,
  });

  // Job Title modal state
  const [jtModalOpen, setJtModalOpen] = useState(false);
  const [editingJt, setEditingJt] = useState<JobTitleRecord | null>(null);
  const [importingJts, setImportingJts] = useState(false);
  const [jtForm, setJtForm] = useState<{
    code: string;
    nameEn: string;
    nameAr: string;
    departmentCode: string;
    isActive: boolean;
  }>({
    code: '',
    nameEn: '',
    nameAr: '',
    departmentCode: '',
    isActive: true,
  });

  // Quick Promote Manager state
  const [promoteUserId, setPromoteUserId] = useState('');
  const [promotingManager, setPromotingManager] = useState(false);

  // Shift Schedule modal & filter state
  const [shiftScopeFilter, setShiftScopeFilter] = useState<'ALL' | ShiftTargetType>('ALL');
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShift, setEditingShift] = useState<ShiftScheduleRecord | null>(null);
  const [importingShifts, setImportingShifts] = useState(false);
  const [shiftForm, setShiftForm] = useState<{
    code: string;
    nameEn: string;
    nameAr: string;
    targetType: ShiftTargetType;
    departmentCode: string;
    employeeId: string;
    startTime: string;
    endTime: string;
    gracePeriodMin: number;
    workingDays: WeekDayCode[];
    isOvernight: boolean;
    isActive: boolean;
    notes: string;
  }>({
    code: '',
    nameEn: '',
    nameAr: '',
    targetType: 'DEPARTMENT',
    departmentCode: '',
    employeeId: '',
    startTime: '09:00',
    endTime: '17:00',
    gracePeriodMin: 15,
    workingDays: DEFAULT_WORK_DAYS,
    isOvernight: false,
    isActive: true,
    notes: '',
  });

  const activeRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null,
    [roles, selectedRoleId]
  );

  // Keep draft synced when selecting a different role
  const selectRoleForEdit = (role: RoleDefinition) => {
    setSelectedRoleId(role.id);
    setRoleDraftNameEn(role.nameEn);
    setRoleDraftNameAr(role.nameAr);
    setRoleDraftLevel(role.hierarchyLevel);
    setRoleDraftPerms(role.permissions.map((p) => ({ ...p })));
    setRoleDirtyId(role.id);
  };

  useEffect(() => {
    if (activeRole && roleDirtyId !== activeRole.id) {
      setRoleDraftNameEn(activeRole.nameEn);
      setRoleDraftNameAr(activeRole.nameAr);
      setRoleDraftLevel(activeRole.hierarchyLevel);
      setRoleDraftPerms(activeRole.permissions.map((p) => ({ ...p })));
      setRoleDirtyId(activeRole.id);
    }
  }, [activeRole, roleDirtyId]);

  const domains = useMemo(() => {
    const set = new Set(permissions.map((p) => p.domain));
    return ['ALL', ...Array.from(set).sort()];
  }, [permissions]);

  const userById = useMemo(() => {
    const map = new Map<string, UserRecord>();
    for (const u of users) map.set(u.id, u);
    return map;
  }, [users]);

  const deptByCode = useMemo(() => {
    const map = new Map<string, DepartmentRecord>();
    for (const d of departments) map.set(d.code.toUpperCase(), d);
    return map;
  }, [departments]);

  const jobTitleById = useMemo(() => {
    const map = new Map<string, JobTitleRecord>();
    for (const jt of jobTitles) map.set(jt.id, jt);
    return map;
  }, [jobTitles]);

  const jobTitleByCode = useMemo(() => {
    const map = new Map<string, JobTitleRecord>();
    for (const jt of jobTitles) map.set(jt.code.toUpperCase(), jt);
    return map;
  }, [jobTitles]);

  const managerUsers = useMemo(() => {
    const deptHeadIds = new Set(
      departments.map((d) => d.managerId).filter((id): id is string => Boolean(id))
    );
    const assignedMgrIds = new Set(
      users.map((u) => u.managerId).filter((id): id is string => Boolean(id))
    );
    return users.filter(
      (u) =>
        u.role === 'DIRECT_MANAGER' ||
        u.role === 'SUPER_ADMIN' ||
        deptHeadIds.has(u.id) ||
        assignedMgrIds.has(u.id)
    );
  }, [users, departments]);

  const promotableUsers = useMemo(
    () => users.filter((u) => u.role !== 'DIRECT_MANAGER' && u.role !== 'SUPER_ADMIN'),
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.fullNameEn.toLowerCase().includes(q) ||
        u.fullNameAr.toLowerCase().includes(q) ||
        (u.username ?? '').toLowerCase().includes(q) ||
        u.employeeCode.toLowerCase().includes(q) ||
        u.mobileNumber.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q) ||
        (u.departmentCode ?? '').toLowerCase().includes(q) ||
        (u.departmentNameEn ?? '').toLowerCase().includes(q) ||
        (u.departmentNameAr ?? '').toLowerCase().includes(q) ||
        (u.jobTitleNameEn ?? '').toLowerCase().includes(q) ||
        (u.jobTitleNameAr ?? '').toLowerCase().includes(q)
    );
  }, [users, search]);

  const filteredDepartments = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return departments;
    return departments.filter(
      (d) =>
        d.code.toLowerCase().includes(q) ||
        d.nameEn.toLowerCase().includes(q) ||
        d.nameAr.toLowerCase().includes(q)
    );
  }, [departments, search]);

  const filteredManagers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return managerUsers;
    return managerUsers.filter(
      (u) =>
        u.fullNameEn.toLowerCase().includes(q) ||
        u.fullNameAr.toLowerCase().includes(q) ||
        (u.username ?? '').toLowerCase().includes(q) ||
        u.employeeCode.toLowerCase().includes(q) ||
        (u.departmentNameEn ?? '').toLowerCase().includes(q) ||
        (u.departmentNameAr ?? '').toLowerCase().includes(q) ||
        (u.jobTitleNameEn ?? '').toLowerCase().includes(q) ||
        (u.jobTitleNameAr ?? '').toLowerCase().includes(q)
    );
  }, [managerUsers, search]);

  const filteredJobTitles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return jobTitles;
    return jobTitles.filter(
      (jt) =>
        jt.code.toLowerCase().includes(q) ||
        jt.nameEn.toLowerCase().includes(q) ||
        jt.nameAr.toLowerCase().includes(q) ||
        (jt.departmentCode ?? '').toLowerCase().includes(q)
    );
  }, [jobTitles, search]);

  const filteredPermissions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return permissions.filter((p) => {
      if (domainFilter !== 'ALL' && p.domain !== domainFilter) return false;
      if (!q) return true;
      return (
        p.code.toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.nameAr.toLowerCase().includes(q) ||
        p.domain.toLowerCase().includes(q)
      );
    });
  }, [permissions, domainFilter, search]);

  const filteredBranches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return branches;
    return branches.filter(
      (b) =>
        b.code.toLowerCase().includes(q) ||
        b.nameEn.toLowerCase().includes(q) ||
        b.nameAr.toLowerCase().includes(q) ||
        (b.siteType ?? '').toLowerCase().includes(q) ||
        (b.cityEn ?? '').toLowerCase().includes(q) ||
        (b.cityAr ?? '').toLowerCase().includes(q) ||
        b.addressEn.toLowerCase().includes(q) ||
        b.addressAr.toLowerCase().includes(q)
    );
  }, [branches, search]);

  const deptShiftByCode = useMemo(() => {
    const map = new Map<string, ShiftScheduleRecord>();
    for (const sh of shiftSchedules) {
      if (sh.targetType === 'DEPARTMENT' && sh.departmentCode && sh.isActive) {
        map.set(sh.departmentCode.toUpperCase(), sh);
      }
    }
    return map;
  }, [shiftSchedules]);

  const filteredShifts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return shiftSchedules.filter((sh) => {
      if (shiftScopeFilter !== 'ALL' && sh.targetType !== shiftScopeFilter) return false;
      if (!q) return true;
      const dept = sh.departmentCode ? deptByCode.get(sh.departmentCode.toUpperCase()) : null;
      const emp = sh.employeeId ? userById.get(sh.employeeId) : null;
      return (
        sh.code.toLowerCase().includes(q) ||
        sh.nameEn.toLowerCase().includes(q) ||
        sh.nameAr.toLowerCase().includes(q) ||
        (sh.departmentCode ?? '').toLowerCase().includes(q) ||
        (dept?.nameEn ?? '').toLowerCase().includes(q) ||
        (dept?.nameAr ?? '').toLowerCase().includes(q) ||
        (emp?.fullNameEn ?? '').toLowerCase().includes(q) ||
        (emp?.fullNameAr ?? '').toLowerCase().includes(q) ||
        (emp?.employeeCode ?? '').toLowerCase().includes(q)
      );
    });
  }, [shiftSchedules, shiftScopeFilter, search, deptByCode, userById]);

  const missingDefaultsCount = useMemo(() => {
    const existingIds = new Set(branches.map((b) => b.id));
    return DEFAULT_BRANCHES.filter((b) => !existingIds.has(b.id)).length;
  }, [branches]);

  const missingDefaultDeptsCount = useMemo(() => {
    const existingIds = new Set(departments.map((d) => d.id));
    const existingCodes = new Set(departments.map((d) => d.code.toUpperCase()));
    return DEFAULT_DEPARTMENTS.filter(
      (d) => !existingIds.has(d.id) && !existingCodes.has(d.code.toUpperCase())
    ).length;
  }, [departments]);

  const missingDefaultJobTitlesCount = useMemo(() => {
    const existingIds = new Set(jobTitles.map((jt) => jt.id));
    const existingCodes = new Set(jobTitles.map((jt) => jt.code.toUpperCase()));
    return DEFAULT_JOB_TITLES.filter(
      (jt) => !existingIds.has(jt.id) && !existingCodes.has(jt.code.toUpperCase())
    ).length;
  }, [jobTitles]);

  const missingDefaultShiftsCount = useMemo(() => {
    const existingIds = new Set(shiftSchedules.map((s) => s.id));
    const existingCodes = new Set(shiftSchedules.map((s) => s.code.toUpperCase()));
    return DEFAULT_SHIFT_SCHEDULES.filter(
      (s) => !existingIds.has(s.id) && !existingCodes.has(s.code.toUpperCase())
    ).length;
  }, [shiftSchedules]);

  const branchInsideEgypt = isInsideEgypt(branchForm.lat, branchForm.lng);

  useEffect(() => {
    if (!branchModalOpen || !branchMapContainerRef.current) return;

    const map = L.map(branchMapContainerRef.current, {
      center: [branchForm.lat, branchForm.lng],
      zoom: 13,
      zoomControl: true,
    });

    const streetLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
    );
    const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    });
    streetLayer.addTo(map);
    L.control.layers({ Street: streetLayer, OpenStreetMap: osmLayer }, undefined, { position: 'topright' }).addTo(map);

    L.rectangle(
      [
        [EGYPT_BOUNDS.minLat, EGYPT_BOUNDS.minLng],
        [EGYPT_BOUNDS.maxLat, EGYPT_BOUNDS.maxLng],
      ],
      { color: '#0F4C81', weight: 1.5, dashArray: '6, 6', fill: false, opacity: 0.35 }
    ).addTo(map);

    const circle = L.circle([branchForm.lat, branchForm.lng], {
      radius: Math.max(25, branchForm.geofenceRadiusM),
      color: '#0F4C81',
      weight: 2,
      fillColor: '#0F4C81',
      fillOpacity: 0.14,
    }).addTo(map);

    const marker = L.circleMarker([branchForm.lat, branchForm.lng], {
      radius: 8,
      color: '#FFFFFF',
      weight: 2.5,
      fillColor: '#0F4C81',
      fillOpacity: 1,
    }).addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      const lat = Number(e.latlng.lat.toFixed(5));
      const lng = Number(e.latlng.lng.toFixed(5));
      const lbl = resolveEgyptPlaceLabel(lat, lng);
      setBranchForm((prev) => ({
        ...prev,
        lat,
        lng,
        addressEn: prev.addressEn.trim() ? prev.addressEn : lbl.en,
        addressAr: prev.addressAr.trim() ? prev.addressAr : lbl.ar,
      }));
    });

    branchMapRef.current = map;
    branchMarkerRef.current = marker;
    branchCircleRef.current = circle;

    const timer = window.setTimeout(() => map.invalidateSize(), 60);
    return () => {
      window.clearTimeout(timer);
      map.remove();
      branchMapRef.current = null;
      branchMarkerRef.current = null;
      branchCircleRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchModalOpen]);

  useEffect(() => {
    const map = branchMapRef.current;
    const marker = branchMarkerRef.current;
    const circle = branchCircleRef.current;
    if (!map || !marker || !circle) return;

    const color = branchInsideEgypt ? '#0F4C81' : '#B91C1C';
    marker.setLatLng([branchForm.lat, branchForm.lng]);
    marker.setStyle({ fillColor: color });
    circle.setLatLng([branchForm.lat, branchForm.lng]);
    circle.setRadius(Math.max(25, Math.min(5000, Number(branchForm.geofenceRadiusM) || 150)));
    circle.setStyle({ color, fillColor: color });
    map.flyTo([branchForm.lat, branchForm.lng], Math.max(map.getZoom(), 13), { duration: 0.3 });
  }, [branchForm.lat, branchForm.lng, branchForm.geofenceRadiusM, branchInsideEgypt]);

  const inheritedPermIdsForForm = useMemo(() => {
    const r = roles.find((item) => item.code === uForm.role);
    return new Set((r?.permissions ?? []).map((b) => b.permissionId));
  }, [roles, uForm.role]);

  if (actor.role !== 'SUPER_ADMIN') {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-20 text-center">
        <Lock className="h-8 w-8 text-slate-300" />
        <div className="mt-3 text-sm font-semibold text-slate-800">
          403 · {locale === 'ar' ? 'قسم الإدارة مقيّد' : 'Administration Restricted'}
        </div>
        <p className="mt-1 max-w-md text-xs text-slate-500">
          {locale === 'ar'
            ? 'إدارة المستخدمين والأدوار والصلاحيات مقتصرة على المشرف العام (SUPER_ADMIN).'
            : 'Managing users, roles, and permissions is restricted to SUPER_ADMIN.'}
        </p>
      </div>
    );
  }

  // --- Handlers: Users ---
  const handleSyncFromDatabase = async () => {
    if (syncingDirectory) return;
    setFeedback(null);
    try {
      const snap = await onSyncDirectory();
      const c = snap.counts;
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تمت المزامنة من قاعدة البيانات: ${c.departments} أقسام، ${c.jobTitles} مسميات، ${c.users} مستخدمين، ${c.managers} مديرين، ${c.roles} أدوار، ${c.permissions} صلاحيات، ${c.branches} فروع ومواقع، ${c.shiftSchedules} ورديات.`
            : `Synced from database: ${c.departments} departments, ${c.jobTitles} job titles, ${c.users} users, ${c.managers} managers, ${c.roles} roles, ${c.permissions} permissions, ${c.branches} branches/sites, ${c.shiftSchedules} shifts.`,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : locale === 'ar'
              ? 'تعذرت المزامنة من قاعدة البيانات.'
              : 'Failed to sync from database.',
      });
    }
  };

  const openAddUser = (presetRole: string = 'EMPLOYEE') => {
    setEditingUser(null);
    setModalError(null);
    setShowUserPassword(false);
    const defaultDept =
      departments.find((d) => d.code === 'FIELD_OPS' && d.isActive) ??
      departments.find((d) => d.isActive) ??
      departments[0];
    const suggestedMgr =
      presetRole === 'DIRECT_MANAGER'
        ? ''
        : defaultDept?.managerId && userById.has(defaultDept.managerId)
          ? defaultDept.managerId
          : users.find((u) => u.role === 'DIRECT_MANAGER')?.id ?? '';
    setUForm({
      fullNameEn: '',
      fullNameAr: '',
      username: '',
      password: '',
      employeeCode: `EMP-${Math.floor(1200 + Math.random() * 8000)}`,
      mobileNumber: '+2010',
      email: '',
      role: presetRole,
      workerCategory: 'WHITE_COLLAR',
      status: 'ACTIVE',
      departmentCode: defaultDept?.code ?? '',
      jobTitleId: '',
      managerId: suggestedMgr,
      preferredLocale: locale,
      customPermissions: [],
    });
    setUserModalOpen(true);
  };

  const openEditUser = (u: UserRecord) => {
    setEditingUser(u);
    setModalError(null);
    setShowUserPassword(false);
    const matchedJobTitle =
      (u.jobTitleId ? jobTitleById.get(u.jobTitleId) : undefined) ??
      (u.jobTitleCode ? jobTitleByCode.get(u.jobTitleCode.toUpperCase()) : undefined);
    setUForm({
      fullNameEn: u.fullNameEn,
      fullNameAr: u.fullNameAr,
      username: u.username ?? '',
      password: '',
      employeeCode: u.employeeCode,
      mobileNumber: u.mobileNumber,
      email: u.email,
      role: u.role,
      workerCategory: u.workerCategory,
      status: u.status,
      departmentCode: u.departmentCode || departments[0]?.code || '',
      jobTitleId: matchedJobTitle?.id ?? u.jobTitleId ?? '',
      managerId: u.managerId ?? '',
      preferredLocale: u.preferredLocale,
      customPermissions: [...(u.customPermissions ?? [])],
    });
    setUserModalOpen(true);
  };

  const handleToggleRegistration = async () => {
    if (togglingReg) return;
    setFeedback(null);
    setTogglingReg(true);
    try {
      const next = !registrationEnabled;
      await adminSetRegistrationEnabled(authUid, actor, next);
      await onRefresh();
      setFeedback({
        ok: true,
        text: next
          ? locale === 'ar'
            ? 'تم تفعيل التسجيل الذاتي للموظفين من الشاشة الرئيسية.'
            : 'Enabled home screen self-registration for new employees.'
          : locale === 'ar'
            ? 'تم تعطيل التسجيل الذاتي للموظفين. يمكن إضافة المستخدمين الجدد عبر المشرف العام فقط.'
            : 'Disabled home screen self-registration. New users can only be added by Super Admin.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : locale === 'ar'
              ? 'تعذر تحديث إعداد التسجيل.'
              : 'Failed to update registration setting.',
      });
    } finally {
      setTogglingReg(false);
    }
  };

  const handlePendingDecision = async (u: UserRecord, decision: 'approve' | 'reject') => {
    setFeedback(null);
    try {
      await decidePendingUser(authUid, actor, u, decision);
      setFeedback({
        ok: true,
        text:
          decision === 'approve'
            ? locale === 'ar'
              ? `تم اعتماد حساب ${u.fullNameAr}.`
              : `Approved account for ${u.fullNameEn}.`
            : locale === 'ar'
              ? `تم رفض طلب ${u.fullNameAr}.`
              : `Rejected registration for ${u.fullNameEn}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Action failed.' });
    }
  };

  const saveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    if (!editingUser && uForm.password.length < 8) {
      setModalError(
        locale === 'ar'
          ? 'كلمة المرور مطلوبة (8 أحرف على الأقل).'
          : 'Password is required (minimum 8 characters).'
      );
      return;
    }
    if (editingUser && uForm.password.length > 0 && uForm.password.length < 8) {
      setModalError(
        locale === 'ar'
          ? 'كلمة المرور الجديدة يجب أن لا تقل عن 8 أحرف.'
          : 'New password must be at least 8 characters.'
      );
      return;
    }
    if (!/^\+[1-9][0-9]{7,14}$/.test(uForm.mobileNumber.trim())) {
      setModalError(
        locale === 'ar'
          ? 'رقم الجوال يجب أن يكون بالصيغة الدولية الكاملة (مثال: +201012345678).'
          : 'Mobile number must be valid E.164 format (e.g. +201012345678).'
      );
      return;
    }
    setSavingModal(true);
    try {
      const { password, departmentCode, jobTitleId, ...restForm } = uForm;
      const selectedDept = deptByCode.get(departmentCode.toUpperCase());
      const selectedJt = jobTitleId ? jobTitleById.get(jobTitleId) : undefined;
      const orgFields = {
        departmentCode: selectedDept?.code ?? (departmentCode || editingUser?.departmentCode || ''),
        departmentNameAr: selectedDept?.nameAr ?? editingUser?.departmentNameAr ?? departmentCode,
        departmentNameEn: selectedDept?.nameEn ?? editingUser?.departmentNameEn ?? departmentCode,
        jobTitleId: selectedJt ? selectedJt.id : jobTitleId ? editingUser?.jobTitleId ?? null : null,
        jobTitleCode: selectedJt ? selectedJt.code : jobTitleId ? editingUser?.jobTitleCode ?? null : null,
        jobTitleNameAr: selectedJt ? selectedJt.nameAr : jobTitleId ? editingUser?.jobTitleNameAr ?? null : null,
        jobTitleNameEn: selectedJt ? selectedJt.nameEn : jobTitleId ? editingUser?.jobTitleNameEn ?? null : null,
      };
      const saved = editingUser
        ? await adminUpdateUser(
            authUid,
            actor,
            editingUser,
            {
              ...restForm,
              ...orgFields,
              ...(password ? { password } : {}),
              mobileNumber: uForm.mobileNumber.trim(),
              managerId: uForm.managerId || null,
            },
            users
          )
        : await adminCreateUser(
            authUid,
            actor,
            {
              ...restForm,
              ...orgFields,
              password,
              mobileNumber: uForm.mobileNumber.trim(),
              managerId: uForm.managerId || null,
            },
            users
          );
      setUserModalOpen(false);
      setModalError(null);
      if (!editingUser) {
        setSearch('');
      }
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingUser
          ? locale === 'ar'
            ? `تم تحديث بيانات وصلاحيات @${saved.username}.`
            : `Updated user @${saved.username} and permissions.`
          : locale === 'ar'
            ? `تمت إضافة المستخدم @${saved.username} (${saved.status}) بنجاح.`
            : `Created user @${saved.username} (${saved.status}).`,
      });
    } catch (err) {
      setModalError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر حفظ بيانات المستخدم.'
            : 'Failed to save user.'
      );
    } finally {
      setSavingModal(false);
    }
  };

  const toggleUserDirectPerm = (permId: string) => {
    setUForm((prev) => ({
      ...prev,
      customPermissions: prev.customPermissions.includes(permId)
        ? prev.customPermissions.filter((id) => id !== permId)
        : [...prev.customPermissions, permId],
    }));
  };

  // --- Handlers: Roles ---
  const toggleRolePermission = (permId: string) => {
    setRoleDraftPerms((prev) => {
      const exists = prev.some((b) => b.permissionId === permId);
      if (exists) return prev.filter((b) => b.permissionId !== permId);
      return [...prev, { permissionId: permId, scope: 'DIRECT_TEAM' }];
    });
  };

  const updateRolePermissionScope = (permId: string, scope: PermissionScope) => {
    setRoleDraftPerms((prev) =>
      prev.map((b) => (b.permissionId === permId ? { ...b, scope } : b))
    );
  };

  const saveSelectedRole = async () => {
    if (!activeRole) return;
    setFeedback(null);
    try {
      await adminUpdateRole(authUid, actor, activeRole, {
        nameEn: roleDraftNameEn,
        nameAr: roleDraftNameAr,
        hierarchyLevel: roleDraftLevel,
        permissions: roleDraftPerms,
      });
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم حفظ تعديلات الدور (${activeRole.code}).`
            : `Saved role "${activeRole.code}" and permission bindings.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to update role.' });
    }
  };

  const createRole = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    setSavingModal(true);
    try {
      const created = await adminCreateRole(authUid, actor, newRoleForm, roles);
      setRoleModalOpen(false);
      setModalError(null);
      setNewRoleForm({ code: '', nameEn: '', nameAr: '', hierarchyLevel: 30 });
      selectRoleForEdit(created);
      await onRefresh();
      setFeedback({
        ok: true,
        text: locale === 'ar' ? 'تم إنشاء الدور الجديد.' : 'New role created.',
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create role.');
    } finally {
      setSavingModal(false);
    }
  };

  // --- Handlers: Permissions ---
  const openAddPerm = () => {
    setEditingPerm(null);
    setModalError(null);
    setPermForm({
      code: '',
      domain: 'operations',
      nameEn: '',
      nameAr: '',
      descriptionEn: '',
      descriptionAr: '',
    });
    setPermModalOpen(true);
  };

  const openEditPerm = (p: PermissionRecord) => {
    setEditingPerm(p);
    setModalError(null);
    setPermForm({
      code: p.code,
      domain: p.domain,
      nameEn: p.nameEn,
      nameAr: p.nameAr,
      descriptionEn: p.descriptionEn,
      descriptionAr: p.descriptionAr,
    });
    setPermModalOpen(true);
  };

  const savePermission = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    setSavingModal(true);
    try {
      await adminSavePermission(authUid, actor, editingPerm, permForm, permissions);
      setPermModalOpen(false);
      setModalError(null);
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingPerm
          ? locale === 'ar' ? 'تم تعديل الصلاحية.' : 'Permission updated.'
          : locale === 'ar' ? 'تمت إضافة الصلاحية الجديدة.' : 'Permission created.',
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save permission.');
    } finally {
      setSavingModal(false);
    }
  };

  // --- Handlers: Branches & Sites ---
  const openAddBranch = () => {
    setEditingBranch(null);
    setModalError(null);
    const lbl = resolveEgyptPlaceLabel(DEFAULT_CAIRO_COORDS.lat, DEFAULT_CAIRO_COORDS.lng);
    setBranchForm({
      code: `ST-${Math.floor(100 + Math.random() * 899)}`,
      nameEn: '',
      nameAr: '',
      siteType: 'BRANCH',
      cityEn: 'Cairo',
      cityAr: 'القاهرة',
      addressEn: lbl.en,
      addressAr: lbl.ar,
      lat: DEFAULT_CAIRO_COORDS.lat,
      lng: DEFAULT_CAIRO_COORDS.lng,
      geofenceRadiusM: 150,
      isActive: true,
    });
    setBranchModalOpen(true);
  };

  const openEditBranch = (b: BranchRecord) => {
    setEditingBranch(b);
    setModalError(null);
    setBranchForm({
      code: b.code,
      nameEn: b.nameEn,
      nameAr: b.nameAr,
      siteType: b.siteType ?? 'BRANCH',
      cityEn: b.cityEn ?? '',
      cityAr: b.cityAr ?? '',
      addressEn: b.addressEn,
      addressAr: b.addressAr,
      lat: b.lat,
      lng: b.lng,
      geofenceRadiusM: b.geofenceRadiusM,
      isActive: b.isActive,
    });
    setBranchModalOpen(true);
  };

  const handleUseCurrentLocationForBranch = () => {
    setModalError(null);
    if (!navigator.geolocation) {
      setModalError(
        locale === 'ar'
          ? 'المتصفح لا يدعم تحديد الموقع المباشر.'
          : 'Browser geolocation is unavailable.'
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(5));
        const lng = Number(pos.coords.longitude.toFixed(5));
        const lbl = resolveEgyptPlaceLabel(lat, lng);
        setBranchForm((prev) => ({
          ...prev,
          lat,
          lng,
          addressEn: lbl.en,
          addressAr: lbl.ar,
        }));
      },
      () => {
        setModalError(
          locale === 'ar'
            ? 'تعذر قراءة موقع الجهاز. انقر على الخريطة لتحديد موقع الفرع أو الموقع.'
            : 'Unable to read device GPS. Click on the map to set site coordinates.'
        );
      },
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 15000 }
    );
  };

  const saveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    if (!branchInsideEgypt) {
      setModalError(
        locale === 'ar'
          ? 'إحداثيات الفرع أو الموقع يجب أن تكون داخل حدود جمهورية مصر العربية.'
          : 'Branch / site coordinates must be within Egypt bounds.'
      );
      return;
    }
    setSavingModal(true);
    try {
      const saved = await adminSaveBranch(authUid, actor, editingBranch, branchForm, branches);
      setBranchModalOpen(false);
      setModalError(null);
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingBranch
          ? locale === 'ar'
            ? `تم تحديث الفرع/الموقع ${saved.nameAr} (${saved.code}).`
            : `Updated branch/site ${saved.nameEn} (${saved.code}).`
          : locale === 'ar'
            ? `تمت إضافة الفرع/الموقع ${saved.nameAr} (${saved.code}).`
            : `Created branch/site ${saved.nameEn} (${saved.code}).`,
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save branch/site.');
    } finally {
      setSavingModal(false);
    }
  };

  const handleImportDefaultBranches = async () => {
    if (importingBranches) return;
    setFeedback(null);
    setImportingBranches(true);
    try {
      const count = await adminSeedDefaultBranches(authUid, actor, branches);
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          count > 0
            ? locale === 'ar'
              ? `تم استيراد ${count} فروع ومواقع افتراضية مسجلة.`
              : `Imported ${count} default registered branches/sites.`
            : locale === 'ar'
              ? 'جميع الفروع والمواقع الافتراضية مسجلة بالفعل.'
              : 'All default branches/sites are already registered.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to import default branches/sites.',
      });
    } finally {
      setImportingBranches(false);
    }
  };

  // --- Handlers: Shift Schedules (per Department or per Employee) ---
  const openAddShift = (presetType: ShiftTargetType = 'DEPARTMENT') => {
    setEditingShift(null);
    setModalError(null);
    const firstDept = departments.find((d) => d.isActive) ?? departments[0];
    const firstEmp = users.find((u) => u.status === 'ACTIVE') ?? users[0];
    setShiftForm({
      code: `SH-${Math.floor(100 + Math.random() * 899)}`,
      nameEn: '',
      nameAr: '',
      targetType: presetType,
      departmentCode: firstDept?.code ?? '',
      employeeId: firstEmp?.id ?? '',
      startTime: '09:00',
      endTime: '17:00',
      gracePeriodMin: 15,
      workingDays: [...DEFAULT_WORK_DAYS],
      isOvernight: false,
      isActive: true,
      notes: '',
    });
    setShiftModalOpen(true);
  };

  const openEditShift = (sh: ShiftScheduleRecord) => {
    setEditingShift(sh);
    setModalError(null);
    setShiftForm({
      code: sh.code,
      nameEn: sh.nameEn,
      nameAr: sh.nameAr,
      targetType: sh.targetType,
      departmentCode: sh.departmentCode ?? '',
      employeeId: sh.employeeId ?? '',
      startTime: sh.startTime,
      endTime: sh.endTime,
      gracePeriodMin: sh.gracePeriodMin,
      workingDays: sh.workingDays.length > 0 ? [...sh.workingDays] : [...DEFAULT_WORK_DAYS],
      isOvernight: sh.isOvernight,
      isActive: sh.isActive,
      notes: sh.notes ?? '',
    });
    setShiftModalOpen(true);
  };

  const toggleShiftDay = (day: WeekDayCode) => {
    setShiftForm((prev) => {
      const exists = prev.workingDays.includes(day);
      const next = exists
        ? prev.workingDays.filter((d) => d !== day)
        : WEEK_DAY_OPTIONS.map((o) => o.code).filter(
            (code) => code === day || prev.workingDays.includes(code)
          );
      return { ...prev, workingDays: next };
    });
  };

  const saveShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    setSavingModal(true);
    try {
      const saved = await adminSaveShiftSchedule(
        authUid,
        actor,
        editingShift,
        {
          code: shiftForm.code,
          nameEn: shiftForm.nameEn,
          nameAr: shiftForm.nameAr,
          targetType: shiftForm.targetType,
          departmentCode: shiftForm.targetType === 'DEPARTMENT' ? shiftForm.departmentCode : null,
          employeeId: shiftForm.targetType === 'EMPLOYEE' ? shiftForm.employeeId : null,
          startTime: shiftForm.startTime,
          endTime: shiftForm.endTime,
          gracePeriodMin: shiftForm.gracePeriodMin,
          workingDays: shiftForm.workingDays,
          isOvernight: shiftForm.isOvernight,
          isActive: shiftForm.isActive,
          notes: shiftForm.notes.trim() || null,
        },
        shiftSchedules
      );
      setShiftModalOpen(false);
      setModalError(null);
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingShift
          ? locale === 'ar'
            ? `تم تحديث جدول الوردية ${saved.nameAr} (${saved.code}).`
            : `Updated shift schedule ${saved.nameEn} (${saved.code}).`
          : locale === 'ar'
            ? `تمت إضافة جدول الوردية ${saved.nameAr} (${saved.code}).`
            : `Created shift schedule ${saved.nameEn} (${saved.code}).`,
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save shift schedule.');
    } finally {
      setSavingModal(false);
    }
  };

  const handleImportDefaultShifts = async () => {
    if (importingShifts) return;
    setFeedback(null);
    setImportingShifts(true);
    try {
      const count = await adminSeedDefaultShiftSchedules(authUid, actor, shiftSchedules);
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          count > 0
            ? locale === 'ar'
              ? `تم استيراد ${count} جداول ورديات افتراضية.`
              : `Imported ${count} default shift schedules.`
            : locale === 'ar'
              ? 'جميع جداول الورديات الافتراضية مضافة بالفعل.'
              : 'All default shift schedules already exist.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to import default shift schedules.',
      });
    } finally {
      setImportingShifts(false);
    }
  };

  // --- Handlers: Departments ---
  const openAddDept = () => {
    setEditingDept(null);
    setModalError(null);
    setDeptForm({
      code: '',
      nameEn: '',
      nameAr: '',
      managerId: users.find((u) => u.role === 'DIRECT_MANAGER')?.id ?? '',
      isActive: true,
    });
    setDeptModalOpen(true);
  };

  const openEditDept = (d: DepartmentRecord) => {
    setEditingDept(d);
    setModalError(null);
    setDeptForm({
      code: d.code,
      nameEn: d.nameEn,
      nameAr: d.nameAr,
      managerId: d.managerId ?? '',
      isActive: d.isActive,
    });
    setDeptModalOpen(true);
  };

  const saveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    setSavingModal(true);
    try {
      const saved = await adminSaveDepartment(
        authUid,
        actor,
        editingDept,
        {
          code: deptForm.code,
          nameEn: deptForm.nameEn,
          nameAr: deptForm.nameAr,
          managerId: deptForm.managerId || null,
          isActive: deptForm.isActive,
        },
        departments
      );
      setDeptModalOpen(false);
      setModalError(null);
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingDept
          ? locale === 'ar'
            ? `تم تحديث القسم ${saved.nameAr} (${saved.code}).`
            : `Updated department ${saved.nameEn} (${saved.code}).`
          : locale === 'ar'
            ? `تمت إضافة القسم ${saved.nameAr} (${saved.code}).`
            : `Created department ${saved.nameEn} (${saved.code}).`,
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save department.');
    } finally {
      setSavingModal(false);
    }
  };

  const handleImportDefaultDepartments = async () => {
    if (importingDepts) return;
    setFeedback(null);
    setImportingDepts(true);
    try {
      const count = await adminSeedDefaultDepartments(authUid, actor, departments);
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          count > 0
            ? locale === 'ar'
              ? `تم استيراد ${count} أقسام افتراضية.`
              : `Imported ${count} default departments.`
            : locale === 'ar'
              ? 'جميع الأقسام الافتراضية مسجلة بالفعل.'
              : 'All default departments already exist.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to import default departments.',
      });
    } finally {
      setImportingDepts(false);
    }
  };

  // --- Handlers: Job Titles ---
  const openAddJobTitle = () => {
    setEditingJt(null);
    setModalError(null);
    setJtForm({
      code: '',
      nameEn: '',
      nameAr: '',
      departmentCode: '',
      isActive: true,
    });
    setJtModalOpen(true);
  };

  const openEditJobTitle = (jt: JobTitleRecord) => {
    setEditingJt(jt);
    setModalError(null);
    setJtForm({
      code: jt.code,
      nameEn: jt.nameEn,
      nameAr: jt.nameAr,
      departmentCode: jt.departmentCode ?? '',
      isActive: jt.isActive,
    });
    setJtModalOpen(true);
  };

  const saveJobTitle = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setModalError(null);
    setSavingModal(true);
    try {
      const saved = await adminSaveJobTitle(
        authUid,
        actor,
        editingJt,
        {
          code: jtForm.code,
          nameEn: jtForm.nameEn,
          nameAr: jtForm.nameAr,
          departmentCode: jtForm.departmentCode || null,
          isActive: jtForm.isActive,
        },
        jobTitles
      );
      setJtModalOpen(false);
      setModalError(null);
      await onRefresh();
      setFeedback({
        ok: true,
        text: editingJt
          ? locale === 'ar'
            ? `تم تحديث المسمى الوظيفي ${saved.nameAr} (${saved.code}).`
            : `Updated job title ${saved.nameEn} (${saved.code}).`
          : locale === 'ar'
            ? `تمت إضافة المسمى الوظيفي ${saved.nameAr} (${saved.code}).`
            : `Created job title ${saved.nameEn} (${saved.code}).`,
      });
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save job title.');
    } finally {
      setSavingModal(false);
    }
  };

  const handleImportDefaultJobTitles = async () => {
    if (importingJts) return;
    setFeedback(null);
    setImportingJts(true);
    try {
      const count = await adminSeedDefaultJobTitles(authUid, actor, jobTitles);
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          count > 0
            ? locale === 'ar'
              ? `تم استيراد ${count} مسميات وظيفية افتراضية.`
              : `Imported ${count} default job titles.`
            : locale === 'ar'
              ? 'جميع المسميات الوظيفية الافتراضية مسجلة بالفعل.'
              : 'All default job titles already exist.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to import default job titles.',
      });
    } finally {
      setImportingJts(false);
    }
  };

  // --- Handlers: Promote / Demote Managers ---
  const handlePromoteManager = async () => {
    if (!promoteUserId || promotingManager) return;
    const target = users.find((u) => u.id === promoteUserId);
    if (!target) return;
    setFeedback(null);
    setPromotingManager(true);
    try {
      await adminSetUserManagerRole(authUid, actor, target, 'DIRECT_MANAGER', users);
      setPromoteUserId('');
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تمت ترقية ${target.fullNameAr} إلى مدير مباشر.`
            : `Promoted ${target.fullNameEn} to Direct Manager.`,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to promote manager.',
      });
    } finally {
      setPromotingManager(false);
    }
  };

  const handleDemoteManager = async (target: UserRecord) => {
    setFeedback(null);
    try {
      await adminSetUserManagerRole(authUid, actor, target, 'EMPLOYEE', users);
      await onRefresh();
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم تغيير دور ${target.fullNameAr} إلى موظف.`
            : `Changed ${target.fullNameEn} to Employee.`,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to change manager role.',
      });
    }
  };

  // --- Delete Confirmation Execution ---
  const executeDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setFeedback(null);
    try {
      if (confirmDelete.kind === 'user') {
        const target = users.find((u) => u.id === confirmDelete.id);
        if (!target) throw new Error('User not found.');
        await adminDeleteUser(authUid, actor, target, users);
      } else if (confirmDelete.kind === 'department') {
        const target = departments.find((d) => d.id === confirmDelete.id);
        if (!target) throw new Error('Department not found.');
        await adminDeleteDepartment(authUid, actor, target, users);
      } else if (confirmDelete.kind === 'jobTitle') {
        const target = jobTitles.find((jt) => jt.id === confirmDelete.id);
        if (!target) throw new Error('Job title not found.');
        await adminDeleteJobTitle(authUid, actor, target, users);
      } else if (confirmDelete.kind === 'role') {
        const target = roles.find((r) => r.id === confirmDelete.id);
        if (!target) throw new Error('Role not found.');
        await adminDeleteRole(authUid, actor, target, users);
        if (selectedRoleId === confirmDelete.id) {
          setRoleDirtyId(null);
        }
      } else if (confirmDelete.kind === 'branch') {
        const target = branches.find((b) => b.id === confirmDelete.id);
        if (!target) throw new Error('Branch / site not found.');
        await adminDeleteBranch(authUid, actor, target);
      } else if (confirmDelete.kind === 'shift') {
        const target = shiftSchedules.find((s) => s.id === confirmDelete.id);
        if (!target) throw new Error('Shift schedule not found.');
        await adminDeleteShiftSchedule(authUid, actor, target);
      } else {
        const target = permissions.find((p) => p.id === confirmDelete.id);
        if (!target) throw new Error('Permission not found.');
        await adminDeletePermission(authUid, actor, target, roles, users);
      }
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم الحذف بنجاح: ${confirmDelete.label}`
            : `Deleted: ${confirmDelete.label}`,
      });
      setConfirmDelete(null);
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Delete rejected.' });
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Segmented Admin Tabs + Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => { setTab('users'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'users' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'المستخدمون' : 'Users'} ({users.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('departments'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'departments' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الأقسام' : 'Departments'} ({departments.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('managers'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'managers' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'المديرون' : 'Managers'} ({managerUsers.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('jobTitles'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'jobTitles' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Briefcase className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'المسميات الوظيفية' : 'Job Titles'} ({jobTitles.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('roles'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'roles' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الأدوار' : 'Roles'} ({roles.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('permissions'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'permissions' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الصلاحيات' : 'Permissions'} ({permissions.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('branches'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'branches' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الفروع والمواقع' : 'Branches & Sites'} ({branches.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('shifts'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
              tab === 'shifts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الورديات' : 'Shifts'} ({shiftSchedules.length})
          </button>
          <button
            type="button"
            onClick={() => { setTab('branding'); setSearch(''); }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'branding' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Palette className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'الهوية والمظهر' : 'Branding'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tab !== 'roles' && tab !== 'branding' && (
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={locale === 'ar' ? 'بحث...' : 'Search...'}
                className="w-48 rounded-lg border border-slate-300 bg-white py-1.5 pe-3 ps-8 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
            </div>
          )}

          <button
            type="button"
            disabled={syncingDirectory}
            onClick={handleSyncFromDatabase}
            title={
              lastSyncedAt
                ? `${locale === 'ar' ? 'آخر مزامنة:' : 'Last synced:'} ${new Date(lastSyncedAt).toLocaleTimeString(locale === 'ar' ? 'ar-EG' : 'en-GB')}`
                : undefined
            }
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#0F4C81] ${syncingDirectory ? 'animate-spin' : ''}`} />
            {syncingDirectory
              ? locale === 'ar' ? 'جاري المزامنة...' : 'Syncing...'
              : locale === 'ar' ? 'مزامنة من القاعدة' : 'Sync from DB'}
          </button>

          {tab === 'users' && (
            <button
              type="button"
              onClick={() => openAddUser('EMPLOYEE')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'إضافة مستخدم' : 'Add User'}
            </button>
          )}
          {tab === 'departments' && (
            <>
              {missingDefaultDeptsCount > 0 && (
                <button
                  type="button"
                  disabled={importingDepts}
                  onClick={handleImportDefaultDepartments}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Download className="h-3.5 w-3.5 text-[#0F4C81]" />
                  {importingDepts
                    ? locale === 'ar' ? 'جاري الاستيراد...' : 'Importing...'
                    : locale === 'ar' ? 'استيراد الأقسام الافتراضية' : 'Import Defaults'}
                </button>
              )}
              <button
                type="button"
                onClick={openAddDept}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
              >
                <Plus className="h-3.5 w-3.5" />
                {locale === 'ar' ? 'إضافة قسم' : 'Add Department'}
              </button>
            </>
          )}
          {tab === 'managers' && (
            <button
              type="button"
              onClick={() => openAddUser('DIRECT_MANAGER')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'إضافة مدير' : 'Add Manager'}
            </button>
          )}
          {tab === 'jobTitles' && (
            <>
              {missingDefaultJobTitlesCount > 0 && (
                <button
                  type="button"
                  disabled={importingJts}
                  onClick={handleImportDefaultJobTitles}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Download className="h-3.5 w-3.5 text-[#0F4C81]" />
                  {importingJts
                    ? locale === 'ar' ? 'جاري الاستيراد...' : 'Importing...'
                    : locale === 'ar' ? 'استيراد المسميات الافتراضية' : 'Import Defaults'}
                </button>
              )}
              <button
                type="button"
                onClick={openAddJobTitle}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
              >
                <Plus className="h-3.5 w-3.5" />
                {locale === 'ar' ? 'إضافة مسمى وظيفي' : 'Add Job Title'}
              </button>
            </>
          )}
          {tab === 'roles' && (
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setRoleModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
            >
              <Plus className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'إضافة دور' : 'Add Role'}
            </button>
          )}
          {tab === 'permissions' && (
            <button
              type="button"
              onClick={openAddPerm}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
            >
              <Plus className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'إضافة صلاحية' : 'Add Permission'}
            </button>
          )}
          {tab === 'branches' && (
            <>
              {missingDefaultsCount > 0 && (
                <button
                  type="button"
                  disabled={importingBranches}
                  onClick={handleImportDefaultBranches}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Download className="h-3.5 w-3.5 text-[#0F4C81]" />
                  {importingBranches
                    ? locale === 'ar' ? 'جاري الاستيراد...' : 'Importing...'
                    : locale === 'ar' ? 'استيراد المواقع الافتراضية' : 'Import Defaults'}
                </button>
              )}
              <button
                type="button"
                onClick={openAddBranch}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
              >
                <Plus className="h-3.5 w-3.5" />
                {locale === 'ar' ? 'إضافة فرع أو موقع' : 'Add Branch / Site'}
              </button>
            </>
          )}
          {tab === 'shifts' && (
            <>
              {missingDefaultShiftsCount > 0 && (
                <button
                  type="button"
                  disabled={importingShifts}
                  onClick={handleImportDefaultShifts}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Download className="h-3.5 w-3.5 text-[#0F4C81]" />
                  {importingShifts
                    ? locale === 'ar' ? 'جاري الاستيراد...' : 'Importing...'
                    : locale === 'ar' ? 'استيراد الورديات الافتراضية' : 'Import Defaults'}
                </button>
              )}
              <button
                type="button"
                onClick={() => openAddShift(shiftScopeFilter === 'EMPLOYEE' ? 'EMPLOYEE' : 'DEPARTMENT')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
              >
                <Plus className="h-3.5 w-3.5" />
                {locale === 'ar' ? 'إضافة جدول وردية' : 'Add Shift Schedule'}
              </button>
            </>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-[#B91C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* TAB 1: USERS */}
      {tab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <span>
                  {locale === 'ar'
                    ? 'التسجيل الذاتي من الشاشة الرئيسية'
                    : 'Home Screen Self-Registration'}
                </span>
                <span
                  className={`text-xs font-semibold ${
                    registrationEnabled ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  {registrationEnabled
                    ? locale === 'ar' ? '· مفعّل' : '· Enabled'
                    : locale === 'ar' ? '· معطّل' : '· Disabled'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {registrationEnabled
                  ? locale === 'ar'
                    ? 'يمكن للموظفين التسجيل من الشاشة الرئيسية (بانتظار اعتماد المدير المباشر أو المشرف العام)، أو يمكنك إضافة المستخدمين مباشرة.'
                    : 'Employees can self-register from the home screen (awaiting manager or Super Admin approval), or you can add users directly.'
                  : locale === 'ar'
                    ? 'خيار التسجيل الذاتي معطّل في الشاشة الرئيسية. يمكن للمشرف العام فقط إضافة مستخدمين جدد عبر زر إضافة مستخدم.'
                    : 'Self-registration is turned off on the home screen. Only the Super Admin can create accounts via Add User.'}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={registrationEnabled}
                disabled={togglingReg}
                onClick={handleToggleRegistration}
                className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-60 ${
                  registrationEnabled
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span
                  className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                    registrationEnabled ? 'bg-emerald-600' : 'bg-slate-400'
                  }`}
                >
                  <span
                    className={`h-3 w-3 rounded-full bg-white transition-transform ${
                      registrationEnabled ? 'translate-x-3 rtl:-translate-x-3' : 'translate-x-0'
                    }`}
                  />
                </span>
                <span>
                  {registrationEnabled
                    ? locale === 'ar' ? 'تعطيل التسجيل' : 'Disable Registration'
                    : locale === 'ar' ? 'تفعيل التسجيل' : 'Enable Registration'}
                </span>
              </button>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-5 py-3 text-start">{locale === 'ar' ? 'المستخدم' : 'User'}</th>
                  <th className="px-4 py-3 text-start">{locale === 'ar' ? 'القسم والمسمى' : 'Department & Title'}</th>
                  <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الدور والمدير' : 'Role & Manager'}</th>
                  <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الفئة والحالة' : 'Category & Status'}</th>
                  <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الصلاحيات' : 'Permissions'}</th>
                  <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((u) => {
                  const roleObj = roles.find((r) => r.code === u.role);
                  const rolePermSet = new Set((roleObj?.permissions ?? []).map((b) => b.permissionId));
                  const extraCount = (u.customPermissions ?? []).filter((id) => !rolePermSet.has(id)).length;
                  const totalEffective = rolePermSet.size + extraCount;
                  const liveDept = u.departmentCode ? deptByCode.get(u.departmentCode.toUpperCase()) : undefined;
                  const deptLabel = liveDept
                    ? (locale === 'ar' ? liveDept.nameAr : liveDept.nameEn)
                    : (locale === 'ar' ? u.departmentNameAr : u.departmentNameEn);
                  const liveJt =
                    (u.jobTitleId ? jobTitleById.get(u.jobTitleId) : undefined) ??
                    (u.jobTitleCode ? jobTitleByCode.get(u.jobTitleCode.toUpperCase()) : undefined);
                  const jtLabel = liveJt
                    ? (locale === 'ar' ? liveJt.nameAr : liveJt.nameEn)
                    : (locale === 'ar' ? u.jobTitleNameAr : u.jobTitleNameEn);
                  const mgr = u.managerId ? userById.get(u.managerId) : undefined;

                  return (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                          <span>{locale === 'ar' ? u.fullNameAr : u.fullNameEn}</span>
                          <span className="font-mono text-xs font-normal text-slate-500">
                            @{u.username}
                          </span>
                          {u.passwordResetRequestedAt && (
                            <span className="text-[11px] font-semibold text-amber-700">
                              · {locale === 'ar' ? 'طلب إعادة كلمة مرور' : 'Reset requested'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                          {u.employeeCode} · {u.mobileNumber} · {u.email}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-medium text-slate-800">
                          {deptLabel || u.departmentCode || '—'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {jtLabel || (locale === 'ar' ? 'بدون مسمى' : 'No job title')}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        <div className="font-medium text-[#0F4C81]">
                          {getRoleLabel(u.role, locale, roles)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {mgr
                            ? `${locale === 'ar' ? 'المدير:' : 'Mgr:'} ${locale === 'ar' ? mgr.fullNameAr : mgr.fullNameEn}`
                            : locale === 'ar' ? 'بدون مدير مباشر' : 'No direct manager'}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        <div>{u.workerCategory} · {u.status}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {u.hasPassword
                            ? locale === 'ar' ? 'كلمة المرور مضبوطة' : 'Password set'
                            : locale === 'ar' ? 'لا توجد كلمة مرور' : 'No password set'}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                        {totalEffective}
                        {extraCount > 0 ? ` (+${extraCount})` : ''}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-end">
                        <div className="inline-flex items-center gap-3 text-xs">
                          {u.status === 'PENDING_APPROVAL' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handlePendingDecision(u, 'approve')}
                                className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline"
                              >
                                <Check className="h-3.5 w-3.5" />
                                {copy.approve}
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePendingDecision(u, 'reject')}
                                className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline"
                              >
                                <X className="h-3.5 w-3.5" />
                                {copy.reject}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditUser(u)}
                            className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {locale === 'ar' ? 'تعديل' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            disabled={u.id === actor.id}
                            onClick={() =>
                              setConfirmDelete({
                                kind: 'user',
                                id: u.id,
                                label: locale === 'ar' ? u.fullNameAr : u.fullNameEn,
                              })
                            }
                            className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {locale === 'ar' ? 'حذف' : 'Delete'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* TAB: DEPARTMENTS */}
      {tab === 'departments' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div className="text-sm font-semibold text-slate-900">
              {locale === 'ar' ? 'الأقسام والإدارات التنظيمية' : 'Organizational Departments'}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {locale === 'ar'
                ? 'أضف وعدّل الأقسام وعيّن مدير كل قسم لربط الموظفين والمسميات الوظيفية تلقائياً عند إضافة المستخدمين.'
                : 'Add and edit departments and assign department heads to link employees and job titles when creating users.'}
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الكود' : 'Code'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'اسم القسم' : 'Department Name'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'رئيس القسم' : 'Department Head'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الموظفون' : 'Employees'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'المسميات' : 'Job Titles'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الحالة' : 'Status'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredDepartments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center text-xs text-slate-500">
                        {locale === 'ar'
                          ? 'لا توجد أقسام مسجلة حالياً. أضف قسماً جديداً أو استورد الأقسام الافتراضية.'
                          : 'No departments found. Add a department or import the default departments.'}
                      </td>
                    </tr>
                  ) : (
                    filteredDepartments.map((d) => {
                      const head = d.managerId ? userById.get(d.managerId) : undefined;
                      const empCount = users.filter((u) => u.departmentCode === d.code).length;
                      const jtCount = jobTitles.filter((jt) => jt.departmentCode === d.code).length;
                      return (
                        <tr key={d.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap px-5 py-3 font-mono text-xs font-semibold text-[#0F4C81]">
                            {d.code}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">
                              {locale === 'ar' ? d.nameAr : d.nameEn}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {locale === 'ar' ? d.nameEn : d.nameAr}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {head ? (
                              <div>
                                <div className="font-medium text-slate-800">
                                  {locale === 'ar' ? head.fullNameAr : head.fullNameEn}
                                </div>
                                <div className="font-mono text-[11px] text-slate-400">@{head.username}</div>
                              </div>
                            ) : (
                              <span className="text-slate-400">{locale === 'ar' ? 'غير معيّن' : 'Unassigned'}</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {empCount}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {jtCount}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                            <span className={d.isActive ? 'text-emerald-700' : 'text-slate-400'}>
                              {d.isActive
                                ? locale === 'ar' ? 'نشط' : 'Active'
                                : locale === 'ar' ? 'غير نشط' : 'Inactive'}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end">
                            <div className="inline-flex items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={() => openEditDept(d)}
                                className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'تعديل' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDelete({
                                    kind: 'department',
                                    id: d.id,
                                    label: `${d.code} — ${locale === 'ar' ? d.nameAr : d.nameEn}`,
                                  })
                                }
                                className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'حذف' : 'Delete'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: MANAGERS */}
      {tab === 'managers' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-900">
                {locale === 'ar' ? 'إدارة المديرين المباشرين ورؤساء الأقسام' : 'Direct Managers & Department Heads'}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {locale === 'ar'
                  ? 'المديرون مرتبطون مباشرة بحسابات المستخدمين لضمان صلاحيات اعتماد المهام والفريق. يمكنك إضافة مدير جديد أو ترقية مستخدم حالي.'
                  : 'Managers are backed by user accounts so team and mission approval permissions stay enforced. Add a new manager or promote an existing user.'}
              </p>
            </div>
            {promotableUsers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={promoteUserId}
                  onChange={(e) => setPromoteUserId(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">
                    {locale === 'ar' ? 'اختر مستخدماً لترقيته...' : 'Select user to promote...'}
                  </option>
                  {promotableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {locale === 'ar' ? u.fullNameAr : u.fullNameEn} (@{u.username})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!promoteUserId || promotingManager}
                  onClick={handlePromoteManager}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#0F4C81] bg-white px-3 py-1.5 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:opacity-50"
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  {promotingManager
                    ? locale === 'ar' ? 'جاري الترقية...' : 'Promoting...'
                    : locale === 'ar' ? 'ترقية إلى مدير' : 'Promote to Manager'}
                </button>
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'المدير' : 'Manager'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'القسم والمسمى' : 'Department & Title'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الدور' : 'Role'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الفريق المباشر' : 'Direct Reports'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الأقسام المُدارة' : 'Managed Depts'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredManagers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-xs text-slate-500">
                        {locale === 'ar' ? 'لا يوجد مديرون مطابقون.' : 'No managers found.'}
                      </td>
                    </tr>
                  ) : (
                    filteredManagers.map((m) => {
                      const directReports = users.filter((u) => u.managerId === m.id).length;
                      const managedDepts = departments.filter((d) => d.managerId === m.id).length;
                      const liveDept = m.departmentCode ? deptByCode.get(m.departmentCode.toUpperCase()) : undefined;
                      const deptLabel = liveDept
                        ? (locale === 'ar' ? liveDept.nameAr : liveDept.nameEn)
                        : (locale === 'ar' ? m.departmentNameAr : m.departmentNameEn);
                      const liveJt =
                        (m.jobTitleId ? jobTitleById.get(m.jobTitleId) : undefined) ??
                        (m.jobTitleCode ? jobTitleByCode.get(m.jobTitleCode.toUpperCase()) : undefined);
                      const jtLabel = liveJt
                        ? (locale === 'ar' ? liveJt.nameAr : liveJt.nameEn)
                        : (locale === 'ar' ? m.jobTitleNameAr : m.jobTitleNameEn);
                      const canDemote =
                        m.role === 'DIRECT_MANAGER' && m.id !== actor.id && directReports === 0;
                      return (
                        <tr key={m.id} className="hover:bg-slate-50">
                          <td className="px-5 py-3">
                            <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                              <span>{locale === 'ar' ? m.fullNameAr : m.fullNameEn}</span>
                              <span className="font-mono text-xs font-normal text-slate-500">
                                @{m.username}
                              </span>
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                              {m.employeeCode} · {m.mobileNumber} · {m.email}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <div className="font-medium text-slate-800">
                              {deptLabel || m.departmentCode || '—'}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {jtLabel || (locale === 'ar' ? 'بدون مسمى' : 'No job title')}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-[#0F4C81]">
                            {getRoleLabel(m.role, locale, roles)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {directReports}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {managedDepts}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end">
                            <div className="inline-flex items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={() => openEditUser(m)}
                                className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'تعديل' : 'Edit'}
                              </button>
                              {m.role === 'DIRECT_MANAGER' && (
                                <button
                                  type="button"
                                  disabled={!canDemote}
                                  title={
                                    directReports > 0
                                      ? locale === 'ar'
                                        ? 'أعد تعيين موظفي الفريق أولاً'
                                        : 'Reassign direct reports first'
                                      : undefined
                                  }
                                  onClick={() => handleDemoteManager(m)}
                                  className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <UserMinus className="h-3.5 w-3.5" />
                                  {locale === 'ar' ? 'تحويل لموظف' : 'Set Employee'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: JOB TITLES */}
      {tab === 'jobTitles' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div className="text-sm font-semibold text-slate-900">
              {locale === 'ar' ? 'المسميات الوظيفية' : 'Job Titles Catalog'}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {locale === 'ar'
                ? 'عرّف المسميات الوظيفية واربطها بالأقسام المناسبة لتظهر مرتبة تلقائياً عند إضافة أو تعديل المستخدمين.'
                : 'Define job titles and optionally scope them to departments so they appear grouped first when adding or editing users.'}
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الكود' : 'Code'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'المسمى الوظيفي' : 'Job Title'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'القسم المرتبط' : 'Linked Department'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الموظفون' : 'Employees'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الحالة' : 'Status'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredJobTitles.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-xs text-slate-500">
                        {locale === 'ar'
                          ? 'لا توجد مسميات وظيفية مسجلة حالياً. أضف مسمى جديداً أو استورد المسميات الافتراضية.'
                          : 'No job titles found. Add a job title or import the default titles.'}
                      </td>
                    </tr>
                  ) : (
                    filteredJobTitles.map((jt) => {
                      const dept = jt.departmentCode ? deptByCode.get(jt.departmentCode.toUpperCase()) : undefined;
                      const empCount = users.filter(
                        (u) => u.jobTitleId === jt.id || u.jobTitleCode === jt.code
                      ).length;
                      return (
                        <tr key={jt.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap px-5 py-3 font-mono text-xs font-semibold text-[#0F4C81]">
                            {jt.code}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">
                              {locale === 'ar' ? jt.nameAr : jt.nameEn}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {locale === 'ar' ? jt.nameEn : jt.nameAr}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {dept ? (
                              <span>{locale === 'ar' ? dept.nameAr : dept.nameEn}</span>
                            ) : jt.departmentCode ? (
                              <span className="font-mono">{jt.departmentCode}</span>
                            ) : (
                              <span className="text-slate-400">
                                {locale === 'ar' ? 'عام (كل الأقسام)' : 'General (All Departments)'}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {empCount}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                            <span className={jt.isActive ? 'text-emerald-700' : 'text-slate-400'}>
                              {jt.isActive
                                ? locale === 'ar' ? 'نشط' : 'Active'
                                : locale === 'ar' ? 'غير نشط' : 'Inactive'}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end">
                            <div className="inline-flex items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={() => openEditJobTitle(jt)}
                                className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'تعديل' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDelete({
                                    kind: 'jobTitle',
                                    id: jt.id,
                                    label: `${jt.code} — ${locale === 'ar' ? jt.nameAr : jt.nameEn}`,
                                  })
                                }
                                className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'حذف' : 'Delete'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ROLES & PERMISSION BINDINGS */}
      {tab === 'roles' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-4">
            <div className="border-b border-slate-200 px-4 py-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {locale === 'ar' ? 'الأدوار المسجلة' : 'Configured Roles'}
              </h3>
            </div>
            <div className="divide-y divide-slate-100">
              {roles.map((r) => {
                const count = users.filter((u) => u.role === r.code).length;
                const isSelected = activeRole?.id === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => selectRoleForEdit(r)}
                    className={`w-full px-4 py-3.5 text-start transition-colors ${
                      isSelected ? 'bg-[#EDF4FA]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {locale === 'ar' ? r.nameAr : r.nameEn}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        L{r.hierarchyLevel}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      {r.code} · {r.permissions.length}{' '}
                      {locale === 'ar' ? 'صلاحية' : 'perms'} · {count}{' '}
                      {locale === 'ar' ? 'مستخدم' : 'users'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-8">
            {activeRole ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="font-mono text-xs text-slate-500">{activeRole.code}</div>
                    <h3 className="mt-0.5 text-base font-semibold text-slate-900">
                      {locale === 'ar' ? activeRole.nameAr : activeRole.nameEn}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={activeRole.code === 'SUPER_ADMIN'}
                      onClick={() =>
                        setConfirmDelete({
                          kind: 'role',
                          id: activeRole.id,
                          label: `${activeRole.code}`,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-[#B91C1C] hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {locale === 'ar' ? 'حذف الدور' : 'Delete Role'}
                    </button>
                    <button
                      type="button"
                      onClick={saveSelectedRole}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0F4C81] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {copy.saveChanges}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">Name (EN)</label>
                    <input
                      value={roleDraftNameEn}
                      onChange={(e) => setRoleDraftNameEn(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">الاسم (AR)</label>
                    <input
                      dir="rtl"
                      value={roleDraftNameAr}
                      onChange={(e) => setRoleDraftNameAr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {locale === 'ar' ? 'المستوى الهرمي' : 'Hierarchy Level'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={roleDraftLevel}
                      onChange={(e) => setRoleDraftLevel(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm tabular-nums focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="border-t border-slate-100 pt-4">
                  <div className="mb-2 text-xs font-semibold text-slate-800">
                    {locale === 'ar'
                      ? 'صلاحيات الدور ونطاق الوصول'
                      : 'Assigned Permissions & Data Scope'}
                  </div>
                  <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {permissions.map((perm) => {
                      const binding = roleDraftPerms.find((b) => b.permissionId === perm.id);
                      const checked = Boolean(binding);
                      return (
                        <div
                          key={perm.id}
                          className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs ${
                            checked ? 'bg-[#EDF4FA]/60' : 'bg-white'
                          }`}
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRolePermission(perm.id)}
                              className="mt-0.5 rounded border-slate-300 text-[#0F4C81]"
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900">
                                {locale === 'ar' ? perm.nameAr : perm.nameEn}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {perm.code} · {perm.domain}
                              </div>
                            </div>
                          </label>

                          {checked && (
                            <select
                              value={binding?.scope ?? 'SELF'}
                              onChange={(e) =>
                                updateRolePermissionScope(perm.id, e.target.value as PermissionScope)
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 focus:border-[#0F4C81] focus:outline-none"
                            >
                              <option value="GLOBAL">GLOBAL</option>
                              <option value="DIRECT_TEAM">DIRECT_TEAM</option>
                              <option value="SELF">SELF</option>
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* TAB 3: PERMISSIONS CATALOG */}
      {tab === 'permissions' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit">
            {domains.map((dom) => (
              <button
                key={dom}
                type="button"
                onClick={() => setDomainFilter(dom)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                  domainFilter === dom
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {dom === 'ALL' ? (locale === 'ar' ? 'الكل' : 'All') : dom}
              </button>
            ))}
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الصلاحية' : 'Permission'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'المجال' : 'Domain'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'الأدوار' : 'Roles'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPermissions.map((p) => {
                    const roleCount = roles.filter((r) =>
                      r.permissions.some((b) => b.permissionId === p.id)
                    ).length;
                    return (
                      <tr key={p.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">
                            {locale === 'ar' ? p.nameAr : p.nameEn}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            <span className="font-mono text-slate-600">{p.code}</span>
                            {p.descriptionEn || p.descriptionAr ? (
                              <>
                                <span className="mx-1.5" aria-hidden="true">·</span>
                                <span>{locale === 'ar' ? p.descriptionAr : p.descriptionEn}</span>
                              </>
                            ) : null}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600">
                          {p.domain}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                          {roleCount}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-end">
                          <div className="inline-flex items-center gap-3 text-xs">
                            <button
                              type="button"
                              onClick={() => openEditPerm(p)}
                              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {locale === 'ar' ? 'تعديل' : 'Edit'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDelete({
                                  kind: 'permission',
                                  id: p.id,
                                  label: p.code,
                                })
                              }
                              className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {locale === 'ar' ? 'حذف' : 'Delete'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: REGISTERED BRANCHES & SITES */}
      {tab === 'branches' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div className="text-sm font-semibold text-slate-900">
              {locale === 'ar'
                ? 'الفروع والمواقع ونقاط العمل المسجلة'
                : 'Registered Branches, Sites & Locations'}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {locale === 'ar'
                ? 'أضف الفروع أو المواقع الميدانية أو المخازن أو مواقع المشاريع مع المدينة والعنوان والإحداثيات ونطاق السياج الجغرافي.'
                : 'Manage company branches, field sites, HQs, warehouses, and project locations with city, address, GPS pin, and geofence radius.'}
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الكود' : 'Code'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'اسم الفرع / الموقع' : 'Branch / Site'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'النوع' : 'Type'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'المدينة / العنوان' : 'City & Location'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الإحداثيات' : 'Coordinates'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'السياج' : 'Geofence'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الحالة' : 'Status'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBranches.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-500">
                        {locale === 'ar'
                          ? 'لا توجد فروع أو مواقع مسجلة حالياً. يمكنك إضافة موقع جديد أو استيراد المواقع الافتراضية.'
                          : 'No registered branches or sites found. Add a branch/site or import the default Egypt locations.'}
                      </td>
                    </tr>
                  ) : (
                    filteredBranches.map((br) => (
                      <tr key={br.id} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-5 py-3 font-mono text-xs font-semibold text-[#0F4C81]">
                          {br.code}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">
                            {locale === 'ar' ? br.nameAr : br.nameEn}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {locale === 'ar' ? br.nameEn : br.nameAr}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-slate-700">
                          {getSiteTypeLabel(br.siteType, locale)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {(br.cityEn || br.cityAr) && (
                            <div className="font-medium text-slate-800">
                              {locale === 'ar' ? (br.cityAr || br.cityEn) : (br.cityEn || br.cityAr)}
                            </div>
                          )}
                          <div className={br.cityEn || br.cityAr ? 'text-[11px] text-slate-500' : ''}>
                            {locale === 'ar' ? br.addressAr : br.addressEn}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                          {br.lat.toFixed(4)}, {br.lng.toFixed(4)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                          {br.geofenceRadiusM} {copy.meters}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                          <span className={br.isActive ? 'text-emerald-700' : 'text-slate-400'}>
                            {br.isActive
                              ? locale === 'ar' ? 'نشط' : 'Active'
                              : locale === 'ar' ? 'غير نشط' : 'Inactive'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-end">
                          <div className="inline-flex items-center gap-3 text-xs">
                            <button
                              type="button"
                              onClick={() => openEditBranch(br)}
                              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {locale === 'ar' ? 'تعديل' : 'Edit'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDelete({
                                  kind: 'branch',
                                  id: br.id,
                                  label: `${br.code} — ${locale === 'ar' ? br.nameAr : br.nameEn}`,
                                })
                              }
                              className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {locale === 'ar' ? 'حذف' : 'Delete'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: SHIFT SCHEDULES (PER DEPARTMENT OR PER EMPLOYEE) */}
      {tab === 'shifts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
            <div>
              <div className="text-sm font-semibold text-slate-900">
                {locale === 'ar'
                  ? 'جداول الورديات ومواعيد العمل'
                  : 'Shift Schedules & Working Hours'}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {locale === 'ar'
                  ? 'حدّد ورديات العمل على مستوى القسم بالكامل أو خصّص وردية فردية لموظف محدد (أولوية الموظف تتجاوز وردية القسم).'
                  : 'Assign working shifts to an entire department or override an individual employee schedule (employee shifts take precedence over department shifts).'}
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['ALL', 'DEPARTMENT', 'EMPLOYEE'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => setShiftScopeFilter(scope)}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    shiftScopeFilter === scope
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {scope === 'ALL'
                    ? locale === 'ar' ? 'الكل' : 'All'
                    : scope === 'DEPARTMENT'
                      ? locale === 'ar' ? 'حسب القسم' : 'By Department'
                      : locale === 'ar' ? 'حسب الموظف' : 'By Employee'}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الكود' : 'Code'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'اسم الوردية' : 'Shift Name'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'النطاق والجهة' : 'Assignment'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'وقت الوردية' : 'Hours'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'أيام العمل' : 'Working Days'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'السماح' : 'Grace'}</th>
                    <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الحالة' : 'Status'}</th>
                    <th className="px-4 py-3 text-end">{locale === 'ar' ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShifts.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-500">
                        {locale === 'ar'
                          ? 'لا توجد جداول ورديات مطابقة. أضف وردية لقسم أو موظف أو استورد الورديات الافتراضية.'
                          : 'No shift schedules found. Add a department or employee shift, or import the defaults.'}
                      </td>
                    </tr>
                  ) : (
                    filteredShifts.map((sh) => {
                      const dept = sh.departmentCode
                        ? deptByCode.get(sh.departmentCode.toUpperCase())
                        : null;
                      const emp = sh.employeeId ? userById.get(sh.employeeId) : null;
                      const deptEmpCount =
                        sh.targetType === 'DEPARTMENT' && sh.departmentCode
                          ? users.filter(
                              (u) => u.departmentCode.toUpperCase() === sh.departmentCode?.toUpperCase()
                            ).length
                          : 0;
                      const overridesDeptShift =
                        sh.targetType === 'EMPLOYEE' && emp?.departmentCode
                          ? deptShiftByCode.get(emp.departmentCode.toUpperCase()) ?? null
                          : null;
                      const dayLabel = sh.workingDays
                        .map((d) => {
                          const found = WEEK_DAY_OPTIONS.find((w) => w.code === d);
                          return found ? (locale === 'ar' ? found.ar : found.en) : d;
                        })
                        .join(' · ');

                      return (
                        <tr key={sh.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap px-5 py-3 font-mono text-xs font-semibold text-[#0F4C81]">
                            {sh.code}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">
                              {locale === 'ar' ? sh.nameAr : sh.nameEn}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {locale === 'ar' ? sh.nameEn : sh.nameAr}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {sh.targetType === 'DEPARTMENT' ? (
                              <div>
                                <div className="font-medium text-slate-900">
                                  {dept
                                    ? locale === 'ar' ? dept.nameAr : dept.nameEn
                                    : sh.departmentCode}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums">
                                  {locale === 'ar'
                                    ? `قسم (${deptEmpCount} موظف)`
                                    : `Department (${deptEmpCount} staff)`}
                                </div>
                              </div>
                            ) : (
                              <div>
                                <div className="font-medium text-slate-900">
                                  {emp
                                    ? locale === 'ar' ? emp.fullNameAr : emp.fullNameEn
                                    : sh.employeeId}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {emp ? `${emp.employeeCode} · ` : ''}
                                  {overridesDeptShift
                                    ? locale === 'ar'
                                      ? `تجاوز وردية (${overridesDeptShift.code})`
                                      : `Overrides ${overridesDeptShift.code}`
                                    : locale === 'ar'
                                      ? 'وردية موظف فردية'
                                      : 'Individual employee'}
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-800 tabular-nums">
                            <div className="inline-flex items-center gap-1.5">
                              <span>{sh.startTime} – {sh.endTime}</span>
                              {sh.isOvernight && (
                                <span
                                  title={locale === 'ar' ? 'وردية ليلية' : 'Overnight shift'}
                                  className="inline-flex items-center gap-0.5 text-[11px] font-sans font-medium text-indigo-700"
                                >
                                  <Moon className="h-3 w-3" />
                                  {locale === 'ar' ? 'ليلي' : '+1d'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600">{dayLabel}</td>
                          <td className="whitespace-nowrap px-4 py-3 text-end font-mono text-xs text-slate-700 tabular-nums">
                            {sh.gracePeriodMin} {locale === 'ar' ? 'د' : 'min'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                            <span className={sh.isActive ? 'text-emerald-700' : 'text-slate-400'}>
                              {sh.isActive
                                ? locale === 'ar' ? 'نشطة' : 'Active'
                                : locale === 'ar' ? 'معطلة' : 'Inactive'}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-end">
                            <div className="inline-flex items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={() => openEditShift(sh)}
                                className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'تعديل' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDelete({
                                    kind: 'shift',
                                    id: sh.id,
                                    label: `${sh.code} — ${locale === 'ar' ? sh.nameAr : sh.nameEn}`,
                                  })
                                }
                                className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {locale === 'ar' ? 'حذف' : 'Delete'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: APP BRANDING, LOGO, SLOGAN, COLOR SCHEME & ANDROID PWA */}
      {tab === 'branding' && (
        <BrandingSettingsPanel
          locale={locale}
          authUid={authUid}
          actor={actor}
          branding={branding}
          onBrandingChange={onBrandingChange}
          onFeedback={setFeedback}
        />
      )}

      {/* MODAL: Add / Edit User */}
      {userModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={saveUser}
            className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingUser
                  ? locale === 'ar' ? 'تعديل المستخدم وتعيين الصلاحيات' : 'Edit User & Permissions'
                  : locale === 'ar' ? 'إضافة مستخدم جديد' : 'Add New User'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setUserModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Full Name (EN)</label>
                <input
                  required
                  value={uForm.fullNameEn}
                  onChange={(e) => setUForm({ ...uForm, fullNameEn: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الاسم الكامل (AR)</label>
                <input
                  dir="rtl"
                  value={uForm.fullNameAr}
                  onChange={(e) => setUForm({ ...uForm, fullNameAr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'اسم المستخدم' : 'Username'}
                </label>
                <input
                  required
                  dir="ltr"
                  autoComplete="off"
                  value={uForm.username}
                  onChange={(e) => setUForm({ ...uForm, username: e.target.value })}
                  placeholder="first.last"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {editingUser
                    ? locale === 'ar'
                      ? 'كلمة مرور جديدة (اتركه فارغاً للإبقاء)'
                      : 'New Password (optional)'
                    : locale === 'ar'
                      ? 'كلمة المرور'
                      : 'Password'}
                </label>
                <div className="relative">
                  <input
                    required={!editingUser}
                    minLength={editingUser ? undefined : 8}
                    dir="ltr"
                    type={showUserPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={uForm.password}
                    onChange={(e) => setUForm({ ...uForm, password: e.target.value })}
                    placeholder={
                      editingUser
                        ? locale === 'ar'
                          ? 'اتركه فارغاً للإبقاء على الحالية'
                          : 'Leave blank to keep current'
                        : 'Min 8 chars'
                    }
                    className="w-full rounded-lg border border-slate-300 py-2 pe-9 ps-3 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowUserPassword((v) => !v)}
                    className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                    aria-label={showUserPassword ? 'Hide password' : 'Show password'}
                  >
                    {showUserPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'كود الموظف' : 'Employee Code'}
                </label>
                <input
                  required
                  value={uForm.employeeCode}
                  onChange={(e) => setUForm({ ...uForm, employeeCode: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الجوال (E.164)' : 'Mobile (E.164)'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={uForm.mobileNumber}
                  onChange={(e) => setUForm({ ...uForm, mobileNumber: e.target.value })}
                  placeholder="+201012345678"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                />
                <span className="mt-0.5 block text-[10px] text-slate-400">
                  {locale === 'ar' ? 'مثال: +201012345678' : 'e.g. +201012345678'}
                </span>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                <input
                  type="email"
                  value={uForm.email}
                  onChange={(e) => setUForm({ ...uForm, email: e.target.value })}
                  placeholder="name@mecg.eg"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الدور' : 'Role'}
                </label>
                <select
                  value={uForm.role}
                  onChange={(e) => setUForm({ ...uForm, role: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.code}>
                      {locale === 'ar' ? r.nameAr : r.nameEn} ({r.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الفئة الميدانية' : 'Worker Category'}
                </label>
                <select
                  value={uForm.workerCategory}
                  onChange={(e) =>
                    setUForm({ ...uForm, workerCategory: e.target.value as WorkerCategoryCode })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  {categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {locale === 'ar' ? c.nameAr : c.nameEn}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الحالة' : 'Status'}
                </label>
                <select
                  value={uForm.status}
                  onChange={(e) => setUForm({ ...uForm, status: e.target.value as UserStatus })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
                  <option value="SUSPENDED">SUSPENDED</option>
                  <option value="ARCHIVED">ARCHIVED</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'القسم' : 'Department'}
                </label>
                <select
                  value={uForm.departmentCode}
                  onChange={(e) => {
                    const nextCode = e.target.value;
                    const dept = deptByCode.get(nextCode.toUpperCase());
                    setUForm((prev) => ({
                      ...prev,
                      departmentCode: nextCode,
                      managerId:
                        !editingUser &&
                        prev.role !== 'DIRECT_MANAGER' &&
                        dept?.managerId &&
                        userById.has(dept.managerId)
                          ? dept.managerId
                          : prev.managerId,
                    }));
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  {departments.length === 0 && (
                    <option value="">
                      {locale === 'ar' ? 'لا توجد أقسام في قاعدة البيانات' : 'No departments in database'}
                    </option>
                  )}
                  {uForm.departmentCode && !deptByCode.has(uForm.departmentCode.toUpperCase()) && (
                    <option value={uForm.departmentCode}>
                      {editingUser
                        ? (locale === 'ar' ? editingUser.departmentNameAr : editingUser.departmentNameEn) || uForm.departmentCode
                        : uForm.departmentCode} ({uForm.departmentCode})
                    </option>
                  )}
                  {departments.map((d) => (
                    <option key={d.id} value={d.code}>
                      {locale === 'ar' ? d.nameAr : d.nameEn} ({d.code})
                    </option>
                  ))}
                </select>
                {departments.length === 0 && (
                  <p className="mt-1 text-[10px] text-amber-700">
                    {locale === 'ar'
                      ? 'أضف أو استورد الأقسام أولاً من تبويب الأقسام.'
                      : 'Add or import departments first in the Departments tab.'}
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'المسمى الوظيفي' : 'Job Title'}
                </label>
                <select
                  value={uForm.jobTitleId}
                  onChange={(e) => setUForm({ ...uForm, jobTitleId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">{locale === 'ar' ? 'بدون مسمى وظيفي' : 'None'}</option>
                  {uForm.jobTitleId && !jobTitleById.has(uForm.jobTitleId) && (
                    <option value={uForm.jobTitleId}>
                      {editingUser
                        ? (locale === 'ar' ? editingUser.jobTitleNameAr : editingUser.jobTitleNameEn) || editingUser.jobTitleCode || uForm.jobTitleId
                        : uForm.jobTitleId}
                    </option>
                  )}
                  {(() => {
                    const deptCode = uForm.departmentCode.toUpperCase();
                    const matching = jobTitles.filter(
                      (jt) => jt.isActive && deptCode && jt.departmentCode?.toUpperCase() === deptCode
                    );
                    const others = jobTitles.filter(
                      (jt) =>
                        jt.isActive &&
                        (!deptCode || jt.departmentCode?.toUpperCase() !== deptCode)
                    );
                    return (
                      <>
                        {matching.length > 0 && (
                          <optgroup
                            label={
                              locale === 'ar'
                                ? 'مسميات هذا القسم'
                                : 'This Department'
                            }
                          >
                            {matching.map((jt) => (
                              <option key={jt.id} value={jt.id}>
                                {locale === 'ar' ? jt.nameAr : jt.nameEn}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {others.length > 0 && (
                          <optgroup
                            label={
                              locale === 'ar'
                                ? 'مسميات أخرى وعامة'
                                : 'Other & General Titles'
                            }
                          >
                            {others.map((jt) => (
                              <option key={jt.id} value={jt.id}>
                                {locale === 'ar' ? jt.nameAr : jt.nameEn}
                                {jt.departmentCode ? ` (${jt.departmentCode})` : ''}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </>
                    );
                  })()}
                </select>
                {jobTitles.length === 0 && (
                  <p className="mt-1 text-[10px] text-amber-700">
                    {locale === 'ar'
                      ? 'أضف أو استورد المسميات من تبويب المسميات الوظيفية.'
                      : 'Add or import job titles in the Job Titles tab.'}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'المدير المباشر' : 'Direct Manager'}
                </label>
                <select
                  value={uForm.managerId}
                  onChange={(e) => setUForm({ ...uForm, managerId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="">{locale === 'ar' ? 'بدون مدير' : 'None'}</option>
                  {(() => {
                    const eligible = users.filter((u) => u.id !== editingUser?.id);
                    const managersFirst = eligible.filter(
                      (u) => u.role === 'DIRECT_MANAGER' || u.role === 'SUPER_ADMIN'
                    );
                    const otherUsers = eligible.filter(
                      (u) => u.role !== 'DIRECT_MANAGER' && u.role !== 'SUPER_ADMIN'
                    );
                    return (
                      <>
                        {managersFirst.length > 0 && (
                          <optgroup label={locale === 'ar' ? 'المديرون' : 'Managers'}>
                            {managersFirst.map((u) => (
                              <option key={u.id} value={u.id}>
                                {locale === 'ar' ? u.fullNameAr : u.fullNameEn} ({getRoleLabel(u.role, locale, roles)})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {otherUsers.length > 0 && (
                          <optgroup label={locale === 'ar' ? 'موظفون آخرون' : 'Other Users'}>
                            {otherUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {locale === 'ar' ? u.fullNameAr : u.fullNameEn} ({getRoleLabel(u.role, locale, roles)})
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </>
                    );
                  })()}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'اللغة المفضلة' : 'Preferred Locale'}
                </label>
                <select
                  value={uForm.preferredLocale}
                  onChange={(e) =>
                    setUForm({ ...uForm, preferredLocale: e.target.value as AppLocale })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  <option value="en">English (LTR)</option>
                  <option value="ar">العربية (RTL)</option>
                </select>
              </div>
            </div>

            {/* Direct permission assignments */}
            <div className="border-t border-slate-100 pt-3">
              <div className="mb-2 text-xs font-semibold text-slate-800">
                {locale === 'ar'
                  ? 'صلاحيات إضافية مباشرة للمستخدم'
                  : 'Direct Permission Assignments (on top of role)'}
              </div>
              <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2.5 sm:grid-cols-2">
                {permissions.map((perm) => {
                  const inherited = inheritedPermIdsForForm.has(perm.id);
                  const checked = inherited || uForm.customPermissions.includes(perm.id);
                  return (
                    <label
                      key={perm.id}
                      className={`flex items-start gap-2 rounded-md px-2 py-1.5 text-xs ${
                        inherited ? 'bg-slate-50 text-slate-500' : 'cursor-pointer hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={inherited}
                        onChange={() => toggleUserDirectPerm(perm.id)}
                        className="mt-0.5 rounded border-slate-300 text-[#0F4C81]"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-800">
                          {locale === 'ar' ? perm.nameAr : perm.nameEn}
                        </span>
                        <span className="block font-mono text-[10px] text-slate-400">
                          {perm.code}
                          {inherited
                            ? locale === 'ar'
                              ? ' · من الدور'
                              : ' · via role'
                            : ''}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setUserModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Create Role */}
      {roleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={createRole}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {locale === 'ar' ? 'إنشاء دور جديد' : 'Create New Role'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setRoleModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {locale === 'ar' ? 'كود الدور' : 'Role Code'}
              </label>
              <input
                required
                dir="ltr"
                value={newRoleForm.code}
                onChange={(e) => setNewRoleForm({ ...newRoleForm, code: e.target.value })}
                placeholder="OPERATIONS_SUPERVISOR"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Name (EN)</label>
                <input
                  required
                  value={newRoleForm.nameEn}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, nameEn: e.target.value })}
                  placeholder="Operations Supervisor"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الاسم (AR)</label>
                <input
                  dir="rtl"
                  value={newRoleForm.nameAr}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, nameAr: e.target.value })}
                  placeholder="مشرف عمليات"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {locale === 'ar' ? 'المستوى الهرمي (1-100)' : 'Hierarchy Level (1–100)'}
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={newRoleForm.hierarchyLevel}
                onChange={(e) =>
                  setNewRoleForm({ ...newRoleForm, hierarchyLevel: Number(e.target.value) })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setRoleModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الإنشاء...' : 'Creating...'
                  : locale === 'ar' ? 'إنشاء الدور' : 'Create Role'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add / Edit Permission */}
      {permModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={savePermission}
            className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingPerm
                  ? locale === 'ar' ? 'تعديل الصلاحية' : 'Edit Permission'
                  : locale === 'ar' ? 'إضافة صلاحية جديدة' : 'Create Permission'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setPermModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'كود الصلاحية' : 'Permission Code'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={permForm.code}
                  onChange={(e) => setPermForm({ ...permForm, code: e.target.value })}
                  placeholder="REPORTS_EXPORT"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'المجال' : 'Domain'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={permForm.domain}
                  onChange={(e) => setPermForm({ ...permForm, domain: e.target.value })}
                  placeholder="reports"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs lowercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Name (EN)</label>
                <input
                  required
                  value={permForm.nameEn}
                  onChange={(e) => setPermForm({ ...permForm, nameEn: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الاسم (AR)</label>
                <input
                  dir="rtl"
                  value={permForm.nameAr}
                  onChange={(e) => setPermForm({ ...permForm, nameAr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Description (EN)</label>
                <input
                  value={permForm.descriptionEn}
                  onChange={(e) => setPermForm({ ...permForm, descriptionEn: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الوصف (AR)</label>
                <input
                  dir="rtl"
                  value={permForm.descriptionAr}
                  onChange={(e) => setPermForm({ ...permForm, descriptionAr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setPermModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add / Edit Registered Branch or Site */}
      {branchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <form
            onSubmit={saveBranch}
            className="max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingBranch
                  ? locale === 'ar' ? 'تعديل الفرع / الموقع' : 'Edit Branch / Site'
                  : locale === 'ar' ? 'إضافة فرع أو موقع جديد' : 'Add Branch / Site'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setBranchModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الكود' : 'Code'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={branchForm.code}
                  onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                  placeholder="ST-CAI"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'نوع الموقع' : 'Site Type'}
                </label>
                <select
                  value={branchForm.siteType}
                  onChange={(e) =>
                    setBranchForm({ ...branchForm, siteType: e.target.value as BranchSiteType })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                >
                  {BRANCH_SITE_TYPES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {locale === 'ar' ? st.ar : st.en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'السياج (م)' : 'Geofence (m)'}
                </label>
                <input
                  type="number"
                  min={25}
                  max={5000}
                  value={branchForm.geofenceRadiusM}
                  onChange={(e) =>
                    setBranchForm({ ...branchForm, geofenceRadiusM: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={branchForm.isActive}
                    onChange={(e) => setBranchForm({ ...branchForm, isActive: e.target.checked })}
                    className="rounded border-slate-300 text-[#0F4C81]"
                  />
                  {locale === 'ar' ? 'نشط للمهام' : 'Active'}
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الاسم (EN)' : 'Site / Branch Name (EN)'}
                </label>
                <input
                  required={!branchForm.nameAr.trim()}
                  value={branchForm.nameEn}
                  onChange={(e) => setBranchForm({ ...branchForm, nameEn: e.target.value })}
                  placeholder="6th of October Field Site"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'الاسم (AR)' : 'Site / Branch Name (AR)'}
                </label>
                <input
                  dir="rtl"
                  required={!branchForm.nameEn.trim()}
                  value={branchForm.nameAr}
                  onChange={(e) => setBranchForm({ ...branchForm, nameAr: e.target.value })}
                  placeholder="موقع 6 أكتوبر الميداني"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'المدينة / المحافظة (EN)' : 'City / Governorate (EN)'}
                </label>
                <input
                  value={branchForm.cityEn}
                  onChange={(e) => setBranchForm({ ...branchForm, cityEn: e.target.value })}
                  placeholder="Cairo"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'المدينة / المحافظة (AR)' : 'City / Governorate (AR)'}
                </label>
                <input
                  dir="rtl"
                  value={branchForm.cityAr}
                  onChange={(e) => setBranchForm({ ...branchForm, cityAr: e.target.value })}
                  placeholder="القاهرة"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'العنوان التفصيلي (EN)' : 'Address / Location Details (EN)'}
                </label>
                <input
                  value={branchForm.addressEn}
                  onChange={(e) => setBranchForm({ ...branchForm, addressEn: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'العنوان التفصيلي (AR)' : 'Address / Location Details (AR)'}
                </label>
                <input
                  dir="rtl"
                  value={branchForm.addressAr}
                  onChange={(e) => setBranchForm({ ...branchForm, addressAr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <EgyptMapSearchBar
                locale={locale}
                onSelect={(item) => {
                  setBranchForm((prev) => ({
                    ...prev,
                    lat: item.lat,
                    lng: item.lng,
                    addressEn: item.addressEn,
                    addressAr: item.addressAr,
                    cityEn: item.kind === 'city' ? item.nameEn : prev.cityEn,
                    cityAr: item.kind === 'city' ? item.nameAr : prev.cityAr,
                  }));
                  const targetZoom = item.kind === 'city' ? 13 : item.kind === 'area' ? 14 : 16;
                  window.setTimeout(() => {
                    branchMapRef.current?.flyTo([item.lat, item.lng], targetZoom, { duration: 0.45 });
                  }, 30);
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  {locale === 'ar'
                    ? 'تحديد الموقع على خريطة مصر (ابحث أو انقر لوضع الدبوس)'
                    : 'Site Location Pin on Egypt Map (Search or click to set)'}
                </span>
                <button
                  type="button"
                  onClick={handleUseCurrentLocationForBranch}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA]"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {locale === 'ar' ? 'موقعي الحالي' : 'Use My Location'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">Latitude</label>
                  <input
                    type="number"
                    step="0.00001"
                    value={branchForm.lat}
                    onChange={(e) =>
                      setBranchForm({ ...branchForm, lat: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">Longitude</label>
                  <input
                    type="number"
                    step="0.00001"
                    value={branchForm.lng}
                    onChange={(e) =>
                      setBranchForm({ ...branchForm, lng: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <div ref={branchMapContainerRef} className="h-[200px] w-full" />
                <div className="flex items-center justify-between border-t border-slate-200 px-3 py-1.5 text-[11px]">
                  <span className={`font-semibold ${branchInsideEgypt ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                    {branchInsideEgypt ? copy.withinGeofence : copy.outsideGeofence}
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {branchForm.lat.toFixed(5)}, {branchForm.lng.toFixed(5)} · {branchForm.geofenceRadiusM} {copy.meters}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setBranchModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal || !branchInsideEgypt}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add / Edit Department */}
      {deptModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <form
            onSubmit={saveDepartment}
            className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingDept
                  ? locale === 'ar' ? 'تعديل القسم' : 'Edit Department'
                  : locale === 'ar' ? 'إضافة قسم جديد' : 'Add Department'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setDeptModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'كود القسم' : 'Department Code'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={deptForm.code}
                  onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value })}
                  placeholder="FIELD_OPS"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={deptForm.isActive}
                    onChange={(e) => setDeptForm({ ...deptForm, isActive: e.target.checked })}
                    className="rounded border-slate-300 text-[#0F4C81]"
                  />
                  {locale === 'ar' ? 'قسم نشط' : 'Active department'}
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Name (EN)</label>
                <input
                  required={!deptForm.nameAr.trim()}
                  value={deptForm.nameEn}
                  onChange={(e) => setDeptForm({ ...deptForm, nameEn: e.target.value })}
                  placeholder="Field Operations"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الاسم (AR)</label>
                <input
                  dir="rtl"
                  required={!deptForm.nameEn.trim()}
                  value={deptForm.nameAr}
                  onChange={(e) => setDeptForm({ ...deptForm, nameAr: e.target.value })}
                  placeholder="العمليات الميدانية"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {locale === 'ar' ? 'مدير / رئيس القسم' : 'Department Head Manager'}
              </label>
              <select
                value={deptForm.managerId}
                onChange={(e) => setDeptForm({ ...deptForm, managerId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              >
                <option value="">{locale === 'ar' ? 'غير معيّن' : 'Unassigned'}</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {locale === 'ar' ? u.fullNameAr : u.fullNameEn} ({getRoleLabel(u.role, locale, roles)})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setDeptModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add / Edit Job Title */}
      {jtModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <form
            onSubmit={saveJobTitle}
            className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingJt
                  ? locale === 'ar' ? 'تعديل المسمى الوظيفي' : 'Edit Job Title'
                  : locale === 'ar' ? 'إضافة مسمى وظيفي جديد' : 'Add Job Title'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setJtModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'كود المسمى' : 'Job Title Code'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={jtForm.code}
                  onChange={(e) => setJtForm({ ...jtForm, code: e.target.value })}
                  placeholder="FIELD_ENG"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={jtForm.isActive}
                    onChange={(e) => setJtForm({ ...jtForm, isActive: e.target.checked })}
                    className="rounded border-slate-300 text-[#0F4C81]"
                  />
                  {locale === 'ar' ? 'مسمى نشط' : 'Active job title'}
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Name (EN)</label>
                <input
                  required={!jtForm.nameAr.trim()}
                  value={jtForm.nameEn}
                  onChange={(e) => setJtForm({ ...jtForm, nameEn: e.target.value })}
                  placeholder="Field Maintenance Engineer"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">الاسم (AR)</label>
                <input
                  dir="rtl"
                  required={!jtForm.nameEn.trim()}
                  value={jtForm.nameAr}
                  onChange={(e) => setJtForm({ ...jtForm, nameAr: e.target.value })}
                  placeholder="مهندس صيانة ميدانية"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {locale === 'ar' ? 'القسم المرتبط (اختياري)' : 'Linked Department (optional)'}
              </label>
              <select
                value={jtForm.departmentCode}
                onChange={(e) => setJtForm({ ...jtForm, departmentCode: e.target.value })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              >
                <option value="">
                  {locale === 'ar' ? 'عام (متاح لجميع الأقسام)' : 'General (All Departments)'}
                </option>
                {departments.map((d) => (
                  <option key={d.id} value={d.code}>
                    {locale === 'ar' ? d.nameAr : d.nameEn} ({d.code})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setJtModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Add / Edit Shift Schedule */}
      {shiftModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <form
            onSubmit={saveShift}
            className="max-h-[92vh] w-full max-w-xl space-y-4 overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingShift
                  ? locale === 'ar' ? 'تعديل جدول الوردية' : 'Edit Shift Schedule'
                  : locale === 'ar' ? 'إضافة جدول وردية جديد' : 'Add Shift Schedule'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShiftModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
                {modalError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'كود الوردية' : 'Shift Code'}
                </label>
                <input
                  required
                  dir="ltr"
                  value={shiftForm.code}
                  onChange={(e) => setShiftForm({ ...shiftForm, code: e.target.value })}
                  placeholder="SH-HQ-AM"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={shiftForm.isActive}
                    onChange={(e) => setShiftForm({ ...shiftForm, isActive: e.target.checked })}
                    className="rounded border-slate-300 text-[#0F4C81]"
                  />
                  {locale === 'ar' ? 'وردية نشطة' : 'Active shift schedule'}
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'اسم الوردية (EN)' : 'Shift Name (EN)'}
                </label>
                <input
                  required={!shiftForm.nameAr.trim()}
                  value={shiftForm.nameEn}
                  onChange={(e) => setShiftForm({ ...shiftForm, nameEn: e.target.value })}
                  placeholder="Morning Shift"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'اسم الوردية (AR)' : 'Shift Name (AR)'}
                </label>
                <input
                  dir="rtl"
                  required={!shiftForm.nameEn.trim()}
                  value={shiftForm.nameAr}
                  onChange={(e) => setShiftForm({ ...shiftForm, nameAr: e.target.value })}
                  placeholder="الوردية الصباحية"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            {/* Target scope toggle */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'تطبيق الوردية على' : 'Assign Shift To'}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShiftForm({ ...shiftForm, targetType: 'DEPARTMENT' })}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      shiftForm.targetType === 'DEPARTMENT'
                        ? 'border-[#0F4C81] bg-[#EDF4FA] text-[#0F4C81]'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {locale === 'ar' ? 'حسب القسم' : 'Per Department'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShiftForm({ ...shiftForm, targetType: 'EMPLOYEE' })}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      shiftForm.targetType === 'EMPLOYEE'
                        ? 'border-[#0F4C81] bg-[#EDF4FA] text-[#0F4C81]'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {locale === 'ar' ? 'حسب الموظف' : 'Per Employee'}
                  </button>
                </div>
              </div>

              {shiftForm.targetType === 'DEPARTMENT' ? (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {locale === 'ar' ? 'القسم' : 'Department'}
                  </label>
                  <select
                    required
                    value={shiftForm.departmentCode}
                    onChange={(e) =>
                      setShiftForm({ ...shiftForm, departmentCode: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                  >
                    <option value="">
                      {locale === 'ar' ? '— اختر القسم —' : '— Select department —'}
                    </option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.code}>
                        {locale === 'ar' ? d.nameAr : d.nameEn} ({d.code})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {locale === 'ar' ? 'الموظف' : 'Employee'}
                  </label>
                  <select
                    required
                    value={shiftForm.employeeId}
                    onChange={(e) => setShiftForm({ ...shiftForm, employeeId: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                  >
                    <option value="">
                      {locale === 'ar' ? '— اختر الموظف —' : '— Select employee —'}
                    </option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {locale === 'ar' ? u.fullNameAr : u.fullNameEn} ({u.employeeCode})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'وقت البدء' : 'Start Time'}
                </label>
                <input
                  type="time"
                  required
                  value={shiftForm.startTime}
                  onChange={(e) => {
                    const startTime = e.target.value;
                    setShiftForm((prev) => ({
                      ...prev,
                      startTime,
                      isOvernight: prev.endTime <= startTime,
                    }));
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'وقت الانتهاء' : 'End Time'}
                </label>
                <input
                  type="time"
                  required
                  value={shiftForm.endTime}
                  onChange={(e) => {
                    const endTime = e.target.value;
                    setShiftForm((prev) => ({
                      ...prev,
                      endTime,
                      isOvernight: endTime <= prev.startTime,
                    }));
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'فترة السماح (دقيقة)' : 'Grace Period (min)'}
                </label>
                <input
                  type="number"
                  min={0}
                  max={180}
                  value={shiftForm.gracePeriodMin}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, gracePeriodMin: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-[#0F4C81] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">
                  {locale === 'ar' ? 'أيام العمل الأسبوعية' : 'Working Days'}
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={shiftForm.isOvernight}
                    onChange={(e) =>
                      setShiftForm({ ...shiftForm, isOvernight: e.target.checked })
                    }
                    className="rounded border-slate-300 text-[#0F4C81]"
                  />
                  {locale === 'ar' ? 'وردية ليلية (تمتد لليوم التالي)' : 'Overnight (ends next day)'}
                </label>
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {WEEK_DAY_OPTIONS.map((d) => {
                  const active = shiftForm.workingDays.includes(d.code);
                  return (
                    <button
                      key={d.code}
                      type="button"
                      onClick={() => toggleShiftDay(d.code)}
                      className={`rounded-lg border py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'border-[#0F4C81] bg-[#0F4C81] text-white'
                          : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {locale === 'ar' ? d.ar : d.en}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {locale === 'ar' ? 'ملاحظات (اختياري)' : 'Notes (optional)'}
              </label>
              <input
                maxLength={300}
                value={shiftForm.notes}
                onChange={(e) => setShiftForm({ ...shiftForm, notes: e.target.value })}
                placeholder={
                  locale === 'ar'
                    ? 'مثال: مرونة الحضور أو تعليمات تسليم الوردية'
                    : 'e.g. Flexible window or handover notes'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={savingModal}
                onClick={() => {
                  setShiftModalOpen(false);
                  setModalError(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {copy.cancel}
              </button>
              <button
                type="submit"
                disabled={savingModal}
                className="rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
              >
                {savingModal
                  ? locale === 'ar' ? 'جاري الحفظ...' : 'Saving...'
                  : copy.saveChanges}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Confirm Delete */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">
              {locale === 'ar' ? 'تأكيد الحذف' : 'Confirm Deletion'}
            </h3>
            <p className="text-xs leading-relaxed text-slate-600">
              {locale === 'ar'
                ? `هل أنت متأكد من حذف "${confirmDelete.label}"؟ سيتم تسجيل هذا الإجراء في سجل التدقيق.`
                : `Are you sure you want to delete "${confirmDelete.label}"? This action will be recorded in the audit log.`}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {copy.cancel}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={executeDelete}
                className="rounded-lg bg-[#B91C1C] px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
              >
                {locale === 'ar' ? 'حذف نهائي' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
