export type AppLocale = 'ar' | 'en';

export type BuiltinRoleCode = 'SUPER_ADMIN' | 'DIRECT_MANAGER' | 'EMPLOYEE';
export type RoleCode = BuiltinRoleCode | (string & {});

export type PermissionScope = 'GLOBAL' | 'DIRECT_TEAM' | 'SELF';

export interface PermissionRecord {
  id: string;
  code: string;
  domain: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
}

export interface RolePermissionBinding {
  permissionId: string;
  scope: PermissionScope;
}

export interface RoleDefinition {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  hierarchyLevel: number;
  isSystem?: boolean;
  permissions: RolePermissionBinding[];
}

export type WorkerCategoryCode =
  | 'DRIVER'
  | 'ADMIN_REP'
  | 'PROCUREMENT'
  | 'FIELD_LABOR'
  | 'WHITE_COLLAR';

export type UserStatus =
  | 'PENDING_OTP'
  | 'PENDING_APPROVAL'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'ARCHIVED';

export type MissionStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'EN_ROUTE'
  | 'ARRIVED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'REJECTED';

export type MissionPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export type AttendanceEventType = 'CHECK_IN' | 'CHECK_OUT';

export type AttendanceSyncState = 'SYNCED' | 'OFFLINE_QUEUED' | 'FLAGGED';

export type WeatherAvailability =
  | 'AVAILABLE'
  | 'WEATHER_PENDING'
  | 'FALLBACK_CACHED'
  | 'UNAVAILABLE';

export interface WorkerCategoryPolicy {
  id: number;
  code: WorkerCategoryCode;
  nameAr: string;
  nameEn: string;
  movingPingIntervalSec: number;
  stationaryPingIntervalSec: number;
  requireGeofenceCheckin: boolean;
  requirePhotoProof: boolean;
  requireWeatherSnapshot: boolean;
  defaultGeofenceM: number;
  colorHex: string;
  descriptionAr: string;
  descriptionEn: string;
}

export interface UserRecord {
  id: string;
  employeeCode: string;
  fullNameAr: string;
  fullNameEn: string;
  mobileNumber: string;
  email: string;
  role: RoleCode;
  workerCategory: WorkerCategoryCode;
  departmentCode: string;
  departmentNameAr: string;
  departmentNameEn: string;
  jobTitleId?: string | null;
  jobTitleCode?: string | null;
  jobTitleNameAr?: string | null;
  jobTitleNameEn?: string | null;
  managerId: string | null;
  preferredLocale: AppLocale;
  status: UserStatus;
  biometricEnrolled: boolean;
  strongBoxBacked: boolean;
  deviceId: string | null;
  deviceModel: string | null;
  deviceRevokedAt: string | null;
  lastSeenAt: string;
  customPermissions?: string[];
  username: string;
  authUid?: string | null;
  hasPassword?: boolean;
  passwordResetRequestedAt?: string | null;
}

export interface ManagerOption {
  id: string;
  fullNameAr: string;
  fullNameEn: string;
  role: RoleCode;
}

export interface PublicAppStatus {
  initialized: boolean;
  registrationEnabled: boolean;
  adminUid?: string | null;
}

export interface AppBrandingConfig {
  appNameEn: string;
  appNameAr: string;
  sloganEn: string;
  sloganAr: string;
  logoDataUrl: string | null;
  primaryColor: string;
  primaryHoverColor: string;
  accentSoftColor: string;
  canvasColor: string;
  updatedAt?: string;
}

export interface AppAboutConfig {
  appName: string;
  appVersion: string;
  ownerName: string;
  email: string;
  updatedAt?: string;
}

export interface AuthStatus {
  needsAdminSetup: boolean;
  adminUsernameHint: string;
  envAdminPasswordActive?: boolean;
}

export interface AuthSessionResponse {
  token: string;
  user: UserRecord;
  expiresAt: string;
}

export interface WeatherSnapshot {
  id: string;
  gridKey: string;
  lat: number;
  lng: number;
  availability: WeatherAvailability;
  provider: string;
  conditionCode: string;
  conditionAr: string;
  conditionEn: string;
  temperatureC: number;
  feelsLikeC: number;
  humidityPct: number;
  windSpeedKmh: number;
  precipitationMm: number;
  isSevereAlert: boolean;
  cacheHit: boolean;
  fetchedAt: string;
}

export type AttendanceVerificationSource = 'SERVER_VERIFIED' | 'CLIENT_FALLBACK';

export type AttendanceAnomalyFlag =
  | 'CLOCK_SKEW'
  | 'LOW_GPS_ACCURACY'
  | 'IMPOSSIBLE_TRAVEL'
  | 'WEATHER_UNVERIFIED'
  | 'MOCK_LOCATION';

export interface AttendancePhotoProof {
  attendanceId: string;
  userId: string;
  managerId: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/webp';
  dataUrl: string;
  byteSize: number;
  createdAt: string;
}

export type ShiftComplianceStatus =
  | 'ON_TIME'
  | 'LATE'
  | 'EARLY_LEAVE'
  | 'OVERTIME'
  | 'OFF_DAY'
  | 'UNSCHEDULED';

export interface AttendanceEvent {
  id: string;
  idempotencyKey: string;
  userId: string;
  managerId?: string | null;
  workerCategory: WorkerCategoryCode;
  missionId: string | null;
  eventType: AttendanceEventType;
  lat: number;
  lng: number;
  accuracyM: number;
  addressLabelAr: string;
  addressLabelEn: string;
  distanceFromTargetM: number | null;
  withinGeofence: boolean | null;
  weather: WeatherSnapshot;
  capturedAtClient: string;
  recordedAtServer: string;
  timezone: string;
  isMockLocation: boolean;
  syncState: AttendanceSyncState;
  photoProofName: string | null;
  photoProofId?: string | null;
  verificationSource?: AttendanceVerificationSource;
  clockSkewSec?: number | null;
  anomalyFlags?: AttendanceAnomalyFlag[];
  shiftId?: string | null;
  shiftCode?: string | null;
  shiftStatus?: ShiftComplianceStatus;
  lateMinutes?: number | null;
  earlyLeaveMinutes?: number | null;
  overtimeMinutes?: number | null;
  notes: string;
  shiftDurationMinutes?: number;
}

export interface MissionStatusTransition {
  fromStatus: MissionStatus | null;
  toStatus: MissionStatus;
  changedBy: string;
  reason: string;
  createdAt: string;
}

export interface MissionRecord {
  id: string;
  referenceCode: string;
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  employeeId: string;
  managerId: string;
  createdBy: string;
  destinationLat: number;
  destinationLng: number;
  destinationAddressAr: string;
  destinationAddressEn: string;
  geofenceRadiusM: number;
  priority: MissionPriority;
  status: MissionStatus;
  scheduledStartAt: string;
  scheduledEndAt: string;
  startedAt: string | null;
  completedAt: string | null;
  history: MissionStatusTransition[];
}

export interface LocationPing {
  userId: string;
  missionId: string | null;
  lat: number;
  lng: number;
  accuracyM: number;
  speedMps: number;
  bearingDeg: number;
  batteryPct: number;
  isMockLocation: boolean;
  capturedAt: string;
  recordedAt: string;
}

export type MissionTrailSource = 'GPS_PING' | 'CHECK_IN' | 'CHECK_OUT' | 'STATUS_CHANGE';

export interface MissionTrailPoint {
  lat: number;
  lng: number;
  recordedAt: string;
  source: MissionTrailSource;
  accuracyM?: number;
  speedMps?: number;
  bearingDeg?: number;
  batteryPct?: number;
  isMockLocation?: boolean;
  status?: MissionStatus | 'STANDBY';
  labelAr?: string;
  labelEn?: string;
}

export interface MissionTrailRecord {
  missionId: string;
  employeeId: string;
  managerId: string;
  points: MissionTrailPoint[];
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  recipientId: string;
  managerId?: string | null;
  actorId?: string | null;
  eventType: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  readAt: string | null;
  createdAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorId: string | null;
  actorAuthUid?: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress: string;
  summaryAr: string;
  summaryEn: string;
  createdAt: string;
}

export interface LiveEmployeeState {
  employeeId: string;
  managerId?: string | null;
  workerCategory: WorkerCategoryCode;
  missionId: string | null;
  lat: number;
  lng: number;
  speedMps: number;
  bearingDeg: number;
  batteryPct: number;
  accuracyM: number;
  status: MissionStatus | 'STANDBY';
  lastWeatherTempC: number;
  lastWeatherConditionAr: string;
  lastWeatherConditionEn: string;
  isSevereWeather: boolean;
  isMockLocation: boolean;
  withinGeofence: boolean;
  distanceFromTargetM: number | null;
  recordedAt: string;
}

export type BranchSiteType = 'HQ' | 'BRANCH' | 'SITE' | 'WAREHOUSE' | 'PROJECT';

export interface BranchRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  siteType?: BranchSiteType | null;
  cityAr?: string | null;
  cityEn?: string | null;
  addressAr: string;
  addressEn: string;
  lat: number;
  lng: number;
  geofenceRadiusM: number;
  isActive: boolean;
}

export interface DepartmentRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  managerId: string | null;
  isActive: boolean;
}

export interface JobTitleRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  departmentCode: string | null;
  isActive: boolean;
}

export type ShiftTargetType = 'DEPARTMENT' | 'EMPLOYEE';

export type WeekDayCode = 'SUN' | 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT';

export interface ShiftScheduleRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  targetType: ShiftTargetType;
  departmentCode: string | null;
  employeeId: string | null;
  startTime: string;
  endTime: string;
  gracePeriodMin: number;
  workingDays: WeekDayCode[];
  isOvernight: boolean;
  isActive: boolean;
  notes?: string | null;
}

export interface BootstrapPayload {
  actor: UserRecord;
  categories: WorkerCategoryPolicy[];
  branches: BranchRecord[];
  departments: DepartmentRecord[];
  jobTitles: JobTitleRecord[];
  shiftSchedules: ShiftScheduleRecord[];
  users: UserRecord[];
  roles: RoleDefinition[];
  permissions: PermissionRecord[];
  missions: MissionRecord[];
  attendance: AttendanceEvent[];
  livePositions: LiveEmployeeState[];
  notifications: NotificationItem[];
  auditLogs: AuditLogEntry[];
  weatherCacheCount: number;
  registrationEnabled: boolean;
  serverTimeUtc: string;
}

export interface DirectorySyncSnapshot {
  departments: DepartmentRecord[];
  jobTitles: JobTitleRecord[];
  users: UserRecord[];
  roles: RoleDefinition[];
  permissions: PermissionRecord[];
  branches: BranchRecord[];
  shiftSchedules: ShiftScheduleRecord[];
  registrationEnabled: boolean;
  counts: {
    departments: number;
    jobTitles: number;
    users: number;
    managers: number;
    roles: number;
    permissions: number;
    branches: number;
    shiftSchedules: number;
  };
  syncedAt: string;
}

export interface CairoSitePreset {
  id: string;
  labelAr: string;
  labelEn: string;
  lat: number;
  lng: number;
  geofenceM: number;
}
