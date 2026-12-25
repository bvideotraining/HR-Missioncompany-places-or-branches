import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { auth, db, provisionAuthUserWithPassword } from './firebase';
import { OperationType, handleFirestoreError } from './firestoreErrors';
import {
  buildSeedBundle,
  DEFAULT_BRANCHES,
  DEFAULT_DEPARTMENTS,
  DEFAULT_JOB_TITLES,
  DEFAULT_SHIFT_SCHEDULES,
  type BootstrapAdminSeedOptions,
} from './seedData';
import {
  DEFAULT_APP_BRANDING,
  normalizeBranding,
} from './branding';
import {
  ABOUT_EMAIL_REGEX,
  DEFAULT_APP_ABOUT,
  normalizeAbout,
} from './about';
import type {
  AppAboutConfig,
  AppBrandingConfig,
  AppLocale,
  AttendanceAnomalyFlag,
  AttendanceEvent,
  AttendancePhotoProof,
  AttendanceSyncState,
  AttendanceVerificationSource,
  AuditLogEntry,
  BootstrapPayload,
  BranchRecord,
  BranchSiteType,
  DepartmentRecord,
  DirectorySyncSnapshot,
  JobTitleRecord,
  LiveEmployeeState,
  MissionPriority,
  MissionRecord,
  MissionStatus,
  MissionTrailPoint,
  MissionTrailRecord,
  NotificationItem,
  PermissionRecord,
  PublicAppStatus,
  RoleDefinition,
  ShiftComplianceStatus,
  ShiftScheduleRecord,
  ShiftTargetType,
  UserRecord,
  UserStatus,
  WeatherSnapshot,
  WeekDayCode,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from './types';

const COLS = {
  publicStatus: 'fm_public',
  usernames: 'fm_usernames',
  passwordResets: 'fm_password_resets',
  authLinks: 'fm_auth_links',
  meta: 'fm_meta',
  categories: 'fm_categories',
  branches: 'fm_branches',
  departments: 'fm_departments',
  jobTitles: 'fm_job_titles',
  shiftSchedules: 'fm_shift_schedules',
  permissions: 'fm_permissions',
  roles: 'fm_roles',
  users: 'fm_users',
  missions: 'fm_missions',
  attendance: 'fm_attendance',
  attendancePhotos: 'fm_attendance_photos',
  livePositions: 'fm_live_positions',
  missionTrails: 'fm_mission_trails',
  notifications: 'fm_notifications',
  auditLogs: 'fm_audit_logs',
} as const;

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
}

function makeUuidShort(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '.')
    .slice(0, 40);
}

function makeInternalAuthEmail(userId: string, salt?: string): string {
  const suffix = salt ? `.${salt}` : '';
  return `${sanitizeId(userId).toLowerCase()}${suffix}@auth.fieldmission.local`;
}

function generateLocalSeqId(): number {
  return Math.floor(Date.now() / 1000) * 1000 + Math.floor(Math.random() * 1000);
}

async function appendAuditLog(
  authUid: string,
  actor: UserRecord | null,
  action: string,
  entityType: string,
  entityId: string,
  summaryAr: string,
  summaryEn: string
): Promise<void> {
  const effectiveAuthUid = auth.currentUser?.uid || authUid;
  // Generate collision-free monotonic ID locally instead of reading/writing fm_meta/bootstrap
  // on every action — saves 1 Firestore read + 1 write per event and keeps fm_meta admin-only.
  const auditId = generateLocalSeqId();
  const logId = sanitizeId(`log-${auditId}-${makeUuidShort()}`);
  const actorName = (
    actor?.fullNameEn?.trim() ||
    actor?.fullNameAr?.trim() ||
    actor?.username?.trim() ||
    'User'
  ).slice(0, 160);
  const entry: AuditLogEntry = {
    id: Math.trunc(auditId),
    actorId: actor?.id ?? null,
    actorAuthUid: effectiveAuthUid,
    actorName,
    action: (action.trim() || 'EVENT').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 80),
    entityType: (entityType.trim() || 'system').slice(0, 80),
    entityId: (entityId.trim() || 'system').slice(0, 128),
    ipAddress: 'cloud',
    summaryAr: summaryAr.slice(0, 500),
    summaryEn: summaryEn.slice(0, 500),
    createdAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, COLS.auditLogs, logId), stripUndefined(entry as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.auditLogs}/${logId}`);
  }
}

async function createNotification(
  recipientId: string,
  eventType: string,
  titleAr: string,
  titleEn: string,
  bodyAr: string,
  bodyEn: string,
  meta?: { managerId?: string | null; actorId?: string | null }
): Promise<void> {
  const id = `notif-${makeUuidShort()}`;
  const cleanRecipient = sanitizeId(recipientId);
  const item: NotificationItem = {
    id,
    recipientId: cleanRecipient,
    managerId: meta?.managerId ? sanitizeId(meta.managerId) : cleanRecipient,
    ...(meta?.actorId ? { actorId: sanitizeId(meta.actorId) } : {}),
    eventType: eventType.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 80),
    titleAr: titleAr.slice(0, 200),
    titleEn: titleEn.slice(0, 200),
    bodyAr: bodyAr.slice(0, 600),
    bodyEn: bodyEn.slice(0, 600),
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, COLS.notifications, id), stripUndefined(item as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.notifications}/${id}`);
  }
}

// --- Initialization & Auth Flows ---
export async function getPublicAppStatus(): Promise<PublicAppStatus> {
  try {
    const snap = await getDoc(doc(db, COLS.publicStatus, 'status'));
    if (!snap.exists()) {
      return { initialized: false, registrationEnabled: true, adminUid: null };
    }
    const data = snap.data() as { initialized?: unknown; registrationEnabled?: unknown; adminUid?: unknown };
    return {
      initialized: data.initialized === true,
      registrationEnabled: data.registrationEnabled !== false,
      adminUid: typeof data.adminUid === 'string' ? data.adminUid : null,
    };
  } catch {
    return { initialized: false, registrationEnabled: true, adminUid: null };
  }
}

export async function checkSystemInitialized(): Promise<boolean> {
  const status = await getPublicAppStatus();
  return status.initialized;
}

export async function isWorkspaceMetaSeeded(): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, COLS.meta, 'bootstrap'));
    return snap.exists() && (snap.data() as { seeded?: unknown })?.seeded === true;
  } catch {
    return false;
  }
}

export async function adminSetRegistrationEnabled(
  authUid: string,
  actor: UserRecord,
  enabled: boolean
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, COLS.publicStatus, 'status'), {
      registrationEnabled: enabled,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.publicStatus}/status`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'REGISTRATION_SETTING_UPDATED',
    'public_status',
    'status',
    enabled
      ? 'تفعيل خيار التسجيل الذاتي للموظفين من الشاشة الرئيسية.'
      : 'تعطيل التسجيل الذاتي للموظفين (الإضافة عبر المشرف العام فقط).',
    enabled
      ? 'Enabled employee self-registration on the home screen.'
      : 'Disabled employee self-registration (Super Admin user creation only).'
  );

  return enabled;
}

export async function bootstrapSuperAdminWithPassword(input: {
  username: string;
  password: string;
  fullNameEn: string;
  fullNameAr: string;
  email: string;
  mobileNumber: string;
  preferredLocale: AppLocale;
}): Promise<UserRecord> {
  const pubStatus = await getPublicAppStatus();
  const currentUser = auth.currentUser;
  let isResuming = false;

  if (pubStatus.initialized) {
    if (currentUser && pubStatus.adminUid === currentUser.uid) {
      const existingAdminSnap = await getDoc(doc(db, COLS.users, 'u-admin-1')).catch(() => null);
      if (existingAdminSnap && existingAdminSnap.exists()) {
        throw new Error('Workspace has already been initialized. Please sign in with your username and password.');
      }
      isResuming = true;
    } else {
      throw new Error('Workspace has already been initialized. Please sign in with your username and password.');
    }
  }

  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw new Error('Username must be 3–40 chars (lowercase letters, numbers, dot, dash, or underscore).');
  }
  if (input.password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  const mobile = input.mobileNumber.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobile)) {
    throw new Error('Mobile number must be valid E.164 format (e.g. +201001112233).');
  }

  let adminUid: string;
  let adminAuthEmail: string;
  if (isResuming && currentUser) {
    adminUid = currentUser.uid;
    adminAuthEmail = currentUser.email || makeInternalAuthEmail('u-admin-1', makeUuidShort());
    await updatePassword(currentUser, input.password).catch(() => {});
  } else {
    adminAuthEmail = makeInternalAuthEmail('u-admin-1', makeUuidShort());
    const cred = await createUserWithEmailAndPassword(auth, adminAuthEmail, input.password);
    adminUid = cred.user.uid;
  }

  const nowIso = new Date().toISOString();

  const opts: BootstrapAdminSeedOptions = {
    username,
    fullNameEn: input.fullNameEn.trim() || 'Tarek El-Menshawy',
    fullNameAr: input.fullNameAr.trim() || input.fullNameEn.trim() || 'طارق المنشاوي',
    email: input.email.trim().toLowerCase() || `${username}@mecg.eg`,
    mobileNumber: mobile,
  };
  const seed = buildSeedBundle(adminUid, opts);
  const adminUser = {
    ...seed.users[0],
    preferredLocale: input.preferredLocale,
    hasPassword: true,
  };

  // Step 1: Lock fm_public/status to this Super Admin's Auth UID (1 rule lookup, no getAfter/existsAfter)
  if (!isResuming) {
    try {
      await setDoc(doc(db, COLS.publicStatus, 'status'), {
        initialized: true,
        registrationEnabled: true,
        adminUid,
        updatedAt: nowIso,
      });
    } catch (err) {
      await signOut(auth).catch(() => {});
      handleFirestoreError(err, OperationType.WRITE, `${COLS.publicStatus}/status`);
    }
  }

  // Step 2: Ensure SUPER_ADMIN auth link exists (verified against fm_public/status.adminUid)
  try {
    const linkRef = doc(db, COLS.authLinks, adminUid);
    const existingLinkSnap = await getDoc(linkRef).catch(() => null);
    if (!existingLinkSnap || !existingLinkSnap.exists()) {
      await setDoc(linkRef, {
        uid: adminUid,
        userId: adminUser.id,
        email: adminUser.email,
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
        updatedAt: nowIso,
      });
    } else {
      await updateDoc(linkRef, {
        email: adminUser.email,
        updatedAt: nowIso,
      });
    }
  } catch (err) {
    await signOut(auth).catch(() => {});
    handleFirestoreError(err, OperationType.WRITE, `${COLS.authLinks}/${adminUid}`);
  }

  // Phase 2: Now isAdmin() == true; write meta, admin profile, and seed collections individually (no batch lookup ceiling)
  const seedWrites: Array<{ path: string; ref: ReturnType<typeof doc>; data: Record<string, unknown>; skipIfExists?: boolean }> = [
    {
      path: `${COLS.meta}/bootstrap`,
      ref: doc(db, COLS.meta, 'bootstrap'),
      data: {
        seeded: true,
        nextAuditId: seed.nextAuditId,
        nextMissionSeq: seed.nextMissionSeq,
        updatedAt: nowIso,
      },
    },
    {
      path: `${COLS.usernames}/${username}`,
      ref: doc(db, COLS.usernames, username),
      data: {
        username,
        userId: adminUser.id,
        authEmail: adminAuthEmail,
        updatedAt: nowIso,
      },
    },
    {
      path: `${COLS.users}/${adminUser.id}`,
      ref: doc(db, COLS.users, adminUser.id),
      data: stripUndefined(adminUser as unknown as Record<string, unknown>),
    },
  ];

  for (const cat of seed.categories) {
    seedWrites.push({
      path: `${COLS.categories}/${cat.code}`,
      ref: doc(db, COLS.categories, cat.code),
      data: cat as unknown as Record<string, unknown>,
    });
  }
  for (const br of seed.branches) {
    seedWrites.push({
      path: `${COLS.branches}/${br.id}`,
      ref: doc(db, COLS.branches, br.id),
      data: br as unknown as Record<string, unknown>,
    });
  }
  for (const dept of seed.departments) {
    seedWrites.push({
      path: `${COLS.departments}/${dept.id}`,
      ref: doc(db, COLS.departments, dept.id),
      data: dept as unknown as Record<string, unknown>,
    });
  }
  for (const jt of seed.jobTitles) {
    seedWrites.push({
      path: `${COLS.jobTitles}/${jt.id}`,
      ref: doc(db, COLS.jobTitles, jt.id),
      data: jt as unknown as Record<string, unknown>,
    });
  }
  for (const sh of seed.shiftSchedules) {
    seedWrites.push({
      path: `${COLS.shiftSchedules}/${sh.id}`,
      ref: doc(db, COLS.shiftSchedules, sh.id),
      data: stripUndefined(sh as unknown as Record<string, unknown>),
    });
  }
  for (const perm of seed.permissions) {
    seedWrites.push({
      path: `${COLS.permissions}/${perm.id}`,
      ref: doc(db, COLS.permissions, perm.id),
      data: perm as unknown as Record<string, unknown>,
    });
  }
  for (const role of seed.roles) {
    seedWrites.push({
      path: `${COLS.roles}/${role.id}`,
      ref: doc(db, COLS.roles, role.id),
      data: role as unknown as Record<string, unknown>,
    });
  }
  for (const u of seed.users.slice(1)) {
    const sampleUser = { ...u, hasPassword: false };
    seedWrites.push({
      path: `${COLS.users}/${sampleUser.id}`,
      ref: doc(db, COLS.users, sampleUser.id),
      data: stripUndefined(sampleUser as unknown as Record<string, unknown>),
    });
    seedWrites.push({
      path: `${COLS.usernames}/${sampleUser.username}`,
      ref: doc(db, COLS.usernames, sampleUser.username),
      data: {
        username: sampleUser.username,
        userId: sampleUser.id,
        authEmail: makeInternalAuthEmail(sampleUser.id),
        updatedAt: nowIso,
      },
    });
  }
  for (const m of seed.missions) {
    seedWrites.push({
      path: `${COLS.missions}/${m.id}`,
      ref: doc(db, COLS.missions, m.id),
      data: stripUndefined(m as unknown as Record<string, unknown>),
    });
  }
  for (const a of seed.attendance) {
    seedWrites.push({
      path: `${COLS.attendance}/${a.id}`,
      ref: doc(db, COLS.attendance, a.id),
      data: stripUndefined(a as unknown as Record<string, unknown>),
    });
  }
  for (const lp of seed.livePositions) {
    seedWrites.push({
      path: `${COLS.livePositions}/${lp.employeeId}`,
      ref: doc(db, COLS.livePositions, lp.employeeId),
      data: stripUndefined(lp as unknown as Record<string, unknown>),
    });
  }
  for (const n of seed.notifications) {
    seedWrites.push({
      path: `${COLS.notifications}/${n.id}`,
      ref: doc(db, COLS.notifications, n.id),
      data: n as unknown as Record<string, unknown>,
    });
  }
  for (const l of seed.auditLogs) {
    seedWrites.push({
      path: `${COLS.auditLogs}/log-${l.id}`,
      ref: doc(db, COLS.auditLogs, `log-${l.id}`),
      data: stripUndefined({ ...l, actorName: adminUser.fullNameEn } as unknown as Record<string, unknown>),
      skipIfExists: true,
    });
  }

  const CONCURRENCY = 4;
  for (let i = 0; i < seedWrites.length; i += CONCURRENCY) {
    const slice = seedWrites.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (item) => {
        try {
          if (item.skipIfExists) {
            const snap = await getDoc(item.ref).catch(() => null);
            if (snap && snap.exists()) return;
          }
          await setDoc(item.ref, item.data);
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, item.path);
        }
      })
    );
  }

  return adminUser;
}

export async function signInWithUsernameAndPassword(
  usernameRaw: string,
  password: string
): Promise<void> {
  const username = normalizeUsername(usernameRaw);
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !password) {
    throw new Error('Please enter a valid username and password.');
  }

  const mapSnap = await getDoc(doc(db, COLS.usernames, username));
  if (!mapSnap.exists()) {
    throw new Error('Invalid username or password.');
  }
  const mapping = mapSnap.data() as { authEmail: string; userId: string };

  try {
    await signInWithEmailAndPassword(auth, mapping.authEmail, password);
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      throw new Error('Invalid username or password.');
    }
    throw err;
  }
}

export async function registerWithUsernameAndPassword(input: {
  fullNameEn: string;
  fullNameAr: string;
  username: string;
  password: string;
  mobileNumber: string;
  email: string;
  employeeCode?: string;
  workerCategory: WorkerCategoryCode;
  preferredLocale: AppLocale;
}): Promise<UserRecord> {
  const pubStatus = await getPublicAppStatus();
  if (!pubStatus.initialized) {
    throw new Error('Workspace setup must be completed by a Super Admin before registering.');
  }
  if (!pubStatus.registrationEnabled) {
    throw new Error('Self-registration is currently disabled by the Super Admin.');
  }
  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw new Error('Username must be 3–40 chars (lowercase letters, numbers, dot, dash, or underscore).');
  }
  if (input.password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  const mobile = input.mobileNumber.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobile)) {
    throw new Error('Mobile number must be valid E.164 format (e.g. +201012345678).');
  }

  const existingNameSnap = await getDoc(doc(db, COLS.usernames, username));
  if (existingNameSnap.exists()) {
    throw new Error('Username is already taken.');
  }

  const userId = `u-${makeUuidShort()}`;
  const authEmail = makeInternalAuthEmail(userId);
  const cred = await createUserWithEmailAndPassword(auth, authEmail, input.password);
  const uid = cred.user.uid;
  const nowIso = new Date().toISOString();

  const email = (input.email.trim() || `${username}@mecg.eg`).toLowerCase();
  const fullNameEn = input.fullNameEn.trim() || username;
  const fullNameAr = input.fullNameAr.trim() || fullNameEn;
  const employeeCode = (input.employeeCode?.trim() || `EMP-${Math.floor(2000 + Math.random() * 7900)}`).toUpperCase();

  const newUser: UserRecord = {
    id: userId,
    authUid: uid,
    username,
    employeeCode: employeeCode.slice(0, 32),
    fullNameAr: fullNameAr.slice(0, 160),
    fullNameEn: fullNameEn.slice(0, 160),
    mobileNumber: mobile,
    email,
    role: 'EMPLOYEE',
    workerCategory: input.workerCategory,
    departmentCode: 'FIELD_OPS',
    departmentNameAr: 'العمليات الميدانية',
    departmentNameEn: 'Field Operations',
    managerId: 'u-mgr-1',
    preferredLocale: input.preferredLocale,
    status: 'PENDING_APPROVAL',
    biometricEnrolled: false,
    strongBoxBacked: false,
    deviceId: `dev-${makeUuidShort()}`,
    deviceModel: 'Web / Mobile Browser',
    deviceRevokedAt: null,
    lastSeenAt: nowIso,
    customPermissions: [],
    hasPassword: true,
  };

  try {
    await setDoc(doc(db, COLS.users, userId), stripUndefined(newUser as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.users}/${userId}`);
  }

  try {
    await setDoc(doc(db, COLS.usernames, username), {
      username,
      userId,
      authEmail,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.usernames}/${username}`);
  }

  try {
    await setDoc(doc(db, COLS.authLinks, uid), {
      uid,
      userId,
      email,
      role: 'EMPLOYEE',
      status: 'PENDING_APPROVAL',
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.authLinks}/${uid}`);
  }

  await createNotification(
    'u-admin-1',
    'ACCOUNT_PENDING_APPROVAL',
    'طلب تسجيل موظف جديد بانتظار الاعتماد',
    'New Employee Registration Awaiting Approval',
    `قام ${newUser.fullNameAr} (@${newUser.username}) بالتسجيل وبانتظار التفعيل.`,
    `${newUser.fullNameEn} (@${newUser.username}) registered and is awaiting approval.`,
    { managerId: 'u-admin-1', actorId: newUser.id }
  );

  await appendAuditLog(
    uid,
    newUser,
    'USER_SELF_REGISTERED',
    'users',
    newUser.employeeCode,
    `تسجيل ذاتي للموظف ${newUser.fullNameAr} (@${newUser.username}).`,
    `Employee self-registered: ${newUser.fullNameEn} (@${newUser.username}).`
  );

  return newUser;
}

export async function requestUsernamePasswordReset(
  usernameRaw: string,
  note: string
): Promise<void> {
  const username = normalizeUsername(usernameRaw);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw new Error('Please enter a valid username.');
  }
  const mapSnap = await getDoc(doc(db, COLS.usernames, username));
  if (!mapSnap.exists()) {
    // Anti-enumeration: do not reveal whether username exists
    return;
  }
  const reqId = `pr-${makeUuidShort()}`;
  const payload = {
    id: reqId,
    username,
    note: note.trim().slice(0, 300),
    status: 'OPEN',
    requestedAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, COLS.passwordResets, reqId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.passwordResets}/${reqId}`);
  }
}

export async function resolveAuthUser(
  authUser: FirebaseUser
): Promise<{ status: 'ACTIVE' | 'PENDING_APPROVAL' | 'SUSPENDED' | 'ARCHIVED' | 'UNLINKED'; user: UserRecord | null }> {
  const linkRef = doc(db, COLS.authLinks, authUser.uid);
  let linkSnap;
  try {
    linkSnap = await getDoc(linkRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${COLS.authLinks}/${authUser.uid}`);
  }

  if (!linkSnap.exists()) {
    return { status: 'UNLINKED', user: null };
  }

  const link = linkSnap.data() as { userId: string };
  try {
    const userSnap = await getDoc(doc(db, COLS.users, link.userId));
    if (!userSnap.exists()) {
      return { status: 'UNLINKED', user: null };
    }
    const user = userSnap.data() as UserRecord;
    if (user.status === 'ACTIVE') return { status: 'ACTIVE', user };
    if (user.status === 'PENDING_APPROVAL' || user.status === 'PENDING_OTP') {
      return { status: 'PENDING_APPROVAL', user };
    }
    return { status: user.status === 'ARCHIVED' ? 'ARCHIVED' : 'SUSPENDED', user };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${COLS.users}/${link.userId}`);
  }
}

export async function loadWorkspaceBootstrap(actor: UserRecord): Promise<BootstrapPayload> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';

  const loadList = async <T,>(colName: string, q: ReturnType<typeof query>): Promise<T[]> => {
    try {
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as T);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    }
  };

  const categoriesP = loadList<WorkerCategoryPolicy>(COLS.categories, query(collection(db, COLS.categories), limit(20)));
  const branchesP = loadList<BranchRecord>(COLS.branches, query(collection(db, COLS.branches), limit(100)));
  const departmentsP = loadList<DepartmentRecord>(COLS.departments, query(collection(db, COLS.departments), limit(100)));
  const jobTitlesP = loadList<JobTitleRecord>(COLS.jobTitles, query(collection(db, COLS.jobTitles), limit(150)));
  const shiftSchedulesP = loadList<ShiftScheduleRecord>(COLS.shiftSchedules, query(collection(db, COLS.shiftSchedules), limit(150)));
  const permissionsP = loadList<PermissionRecord>(COLS.permissions, query(collection(db, COLS.permissions), limit(100)));
  const rolesP = loadList<RoleDefinition>(COLS.roles, query(collection(db, COLS.roles), limit(50)));

  const usersP = isAdmin
    ? loadList<UserRecord>(COLS.users, query(collection(db, COLS.users), limit(200)))
    : isManager
    ? Promise.all([
        loadList<UserRecord>(COLS.users, query(collection(db, COLS.users), where('managerId', '==', actor.id), limit(100))),
        getDoc(doc(db, COLS.users, actor.id)).then((s) => (s.exists() ? [s.data() as UserRecord] : [])),
      ]).then(([team, self]) => {
        const map = new Map<string, UserRecord>();
        for (const u of [...self, ...team]) map.set(u.id, u);
        return Array.from(map.values());
      })
    : Promise.resolve([actor]);

  const resetsP = isAdmin
    ? loadList<{ id: string; username: string; requestedAt: string }>(
        COLS.passwordResets,
        query(collection(db, COLS.passwordResets), where('status', '==', 'OPEN'), limit(50))
      )
    : Promise.resolve([]);

  const missionsP = isAdmin
    ? loadList<MissionRecord>(COLS.missions, query(collection(db, COLS.missions), limit(200)))
    : isManager
    ? loadList<MissionRecord>(COLS.missions, query(collection(db, COLS.missions), where('managerId', '==', actor.id), limit(100)))
    : loadList<MissionRecord>(COLS.missions, query(collection(db, COLS.missions), where('employeeId', '==', actor.id), limit(100)));

  const attendanceP = isAdmin
    ? loadList<AttendanceEvent>(COLS.attendance, query(collection(db, COLS.attendance), limit(200)))
    : isManager
    ? loadList<AttendanceEvent>(COLS.attendance, query(collection(db, COLS.attendance), where('managerId', '==', actor.id), limit(100)))
    : loadList<AttendanceEvent>(COLS.attendance, query(collection(db, COLS.attendance), where('userId', '==', actor.id), limit(100)));

  const livePositionsP = isAdmin
    ? loadList<LiveEmployeeState>(COLS.livePositions, query(collection(db, COLS.livePositions), limit(200)))
    : isManager
    ? loadList<LiveEmployeeState>(COLS.livePositions, query(collection(db, COLS.livePositions), where('managerId', '==', actor.id), limit(100)))
    : loadList<LiveEmployeeState>(COLS.livePositions, query(collection(db, COLS.livePositions), where('employeeId', '==', actor.id), limit(20)));

  const notificationsP = isAdmin || isManager
    ? loadList<NotificationItem>(COLS.notifications, query(collection(db, COLS.notifications), limit(80)))
    : loadList<NotificationItem>(COLS.notifications, query(collection(db, COLS.notifications), where('recipientId', '==', actor.id), limit(80)));

  const auditLogsP = isAdmin
    ? loadList<AuditLogEntry>(COLS.auditLogs, query(collection(db, COLS.auditLogs), limit(150)))
    : Promise.resolve([]);

  const [
    publicStatus,
    categories,
    branches,
    departments,
    jobTitles,
    shiftSchedules,
    permissions,
    roles,
    rawUsers,
    openResets,
    missions,
    attendance,
    livePositions,
    notifications,
    auditLogs,
  ] = await Promise.all([
    getPublicAppStatus(),
    categoriesP,
    branchesP,
    departmentsP,
    jobTitlesP,
    shiftSchedulesP,
    permissionsP,
    rolesP,
    usersP,
    resetsP,
    missionsP,
    attendanceP,
    livePositionsP,
    notificationsP,
    auditLogsP,
  ]);

  const users = normalizeUsersWithResets(rawUsers, openResets);

  categories.sort((a, b) => a.id - b.id);
  branches.sort((a, b) => a.code.localeCompare(b.code));
  departments.sort((a, b) => a.code.localeCompare(b.code));
  jobTitles.sort((a, b) => a.code.localeCompare(b.code));
  shiftSchedules.sort((a, b) => a.code.localeCompare(b.code));
  roles.sort((a, b) => b.hierarchyLevel - a.hierarchyLevel);
  attendance.sort((a, b) => b.recordedAtServer.localeCompare(a.recordedAtServer));
  notifications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  auditLogs.sort((a, b) => b.id - a.id);

  const freshActor = users.find((u) => u.id === actor.id) ?? actor;

  return {
    actor: freshActor,
    categories,
    branches,
    departments,
    jobTitles,
    shiftSchedules,
    users,
    roles,
    permissions,
    missions,
    attendance,
    livePositions,
    notifications,
    auditLogs,
    weatherCacheCount: 0,
    registrationEnabled: publicStatus.registrationEnabled,
    serverTimeUtc: new Date().toISOString(),
  };
}

function normalizeUsersWithResets(
  rawUsers: UserRecord[],
  openResets: Array<{ id: string; username: string; requestedAt: string }>
): UserRecord[] {
  const resetByUsername = new Map<string, string>();
  for (const r of openResets) {
    resetByUsername.set(r.username, r.requestedAt);
  }
  const normalized = rawUsers.map((u) => ({
    ...u,
    hasPassword: u.hasPassword ?? Boolean(u.authUid),
    passwordResetRequestedAt: resetByUsername.get(u.username) ?? u.passwordResetRequestedAt ?? null,
  }));
  normalized.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
  return normalized;
}

export function computeManagerCount(
  users: UserRecord[],
  departments: DepartmentRecord[]
): number {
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
  ).length;
}

/**
 * Forces a fresh server read (bypassing local Firestore cache) for departments,
 * job titles, users (and derived managers), roles, permissions, and branches.
 */
export async function syncDirectoryFromDatabase(
  actor: UserRecord
): Promise<DirectorySyncSnapshot> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';

  const loadListFromServer = async <T,>(colName: string, q: ReturnType<typeof query>): Promise<T[]> => {
    try {
      const snap = await getDocsFromServer(q);
      return snap.docs.map((d) => d.data() as T);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    }
  };

  const publicStatusP = getDocFromServer(doc(db, COLS.publicStatus, 'status'))
    .then((snap) => {
      if (!snap.exists()) return { registrationEnabled: true };
      const data = snap.data() as { registrationEnabled?: unknown };
      return { registrationEnabled: data.registrationEnabled !== false };
    })
    .catch(() => ({ registrationEnabled: true }));

  const departmentsP = loadListFromServer<DepartmentRecord>(
    COLS.departments,
    query(collection(db, COLS.departments), limit(100))
  );
  const jobTitlesP = loadListFromServer<JobTitleRecord>(
    COLS.jobTitles,
    query(collection(db, COLS.jobTitles), limit(150))
  );
  const branchesP = loadListFromServer<BranchRecord>(
    COLS.branches,
    query(collection(db, COLS.branches), limit(100))
  );
  const shiftSchedulesP = loadListFromServer<ShiftScheduleRecord>(
    COLS.shiftSchedules,
    query(collection(db, COLS.shiftSchedules), limit(150))
  );
  const rolesP = loadListFromServer<RoleDefinition>(
    COLS.roles,
    query(collection(db, COLS.roles), limit(50))
  );
  const permissionsP = loadListFromServer<PermissionRecord>(
    COLS.permissions,
    query(collection(db, COLS.permissions), limit(100))
  );

  const usersP = isAdmin
    ? loadListFromServer<UserRecord>(COLS.users, query(collection(db, COLS.users), limit(200)))
    : isManager
      ? Promise.all([
          loadListFromServer<UserRecord>(
            COLS.users,
            query(collection(db, COLS.users), where('managerId', '==', actor.id), limit(100))
          ),
          getDocFromServer(doc(db, COLS.users, actor.id))
            .then((s) => (s.exists() ? [s.data() as UserRecord] : []))
            .catch((err) => handleFirestoreError(err, OperationType.GET, `${COLS.users}/${actor.id}`)),
        ]).then(([team, self]) => {
          const map = new Map<string, UserRecord>();
          for (const u of [...self, ...team]) map.set(u.id, u);
          return Array.from(map.values());
        })
      : getDocFromServer(doc(db, COLS.users, actor.id))
          .then((s) => (s.exists() ? [s.data() as UserRecord] : [actor]))
          .catch((err) => handleFirestoreError(err, OperationType.GET, `${COLS.users}/${actor.id}`));

  const resetsP = isAdmin
    ? loadListFromServer<{ id: string; username: string; requestedAt: string }>(
        COLS.passwordResets,
        query(collection(db, COLS.passwordResets), where('status', '==', 'OPEN'), limit(50))
      )
    : Promise.resolve([]);

  const [publicStatus, departments, jobTitles, branches, shiftSchedules, roles, permissions, rawUsers, openResets] =
    await Promise.all([
      publicStatusP,
      departmentsP,
      jobTitlesP,
      branchesP,
      shiftSchedulesP,
      rolesP,
      permissionsP,
      usersP,
      resetsP,
    ]);

  departments.sort((a, b) => a.code.localeCompare(b.code));
  jobTitles.sort((a, b) => a.code.localeCompare(b.code));
  branches.sort((a, b) => a.code.localeCompare(b.code));
  shiftSchedules.sort((a, b) => a.code.localeCompare(b.code));
  roles.sort((a, b) => b.hierarchyLevel - a.hierarchyLevel);
  permissions.sort((a, b) => a.code.localeCompare(b.code));

  const users = normalizeUsersWithResets(rawUsers, openResets);
  const managers = computeManagerCount(users, departments);

  return {
    departments,
    jobTitles,
    users,
    roles,
    permissions,
    branches,
    shiftSchedules,
    registrationEnabled: publicStatus.registrationEnabled,
    counts: {
      departments: departments.length,
      jobTitles: jobTitles.length,
      users: users.length,
      managers,
      roles: roles.length,
      permissions: permissions.length,
      branches: branches.length,
      shiftSchedules: shiftSchedules.length,
    },
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Attaches bounded real-time Firestore listeners for departments, job titles,
 * branches, shift schedules, roles, permissions, and role-scoped users so UI
 * state stays synced with the database automatically.
 */
export function subscribeDirectoryFromDatabase(
  actor: Pick<UserRecord, 'id' | 'role'>,
  handlers: {
    onDepartments: (items: DepartmentRecord[]) => void;
    onJobTitles: (items: JobTitleRecord[]) => void;
    onBranches: (items: BranchRecord[]) => void;
    onShiftSchedules: (items: ShiftScheduleRecord[]) => void;
    onRoles: (items: RoleDefinition[]) => void;
    onPermissions: (items: PermissionRecord[]) => void;
    onUsers: (items: UserRecord[]) => void;
    onError?: (err: Error) => void;
  }
): () => void {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';
  const unsubs: Array<() => void> = [];

  const reportError = (err: unknown, op: OperationType, path: string) => {
    try {
      handleFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.departments), limit(100)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as DepartmentRecord);
        items.sort((a, b) => a.code.localeCompare(b.code));
        handlers.onDepartments(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.departments)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.jobTitles), limit(150)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as JobTitleRecord);
        items.sort((a, b) => a.code.localeCompare(b.code));
        handlers.onJobTitles(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.jobTitles)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.branches), limit(100)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as BranchRecord);
        items.sort((a, b) => a.code.localeCompare(b.code));
        handlers.onBranches(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.branches)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.shiftSchedules), limit(150)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as ShiftScheduleRecord);
        items.sort((a, b) => a.code.localeCompare(b.code));
        handlers.onShiftSchedules(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.shiftSchedules)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.roles), limit(50)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as RoleDefinition);
        items.sort((a, b) => b.hierarchyLevel - a.hierarchyLevel);
        handlers.onRoles(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.roles)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, COLS.permissions), limit(100)),
      (snap) => {
        const items = snap.docs.map((d) => d.data() as PermissionRecord);
        items.sort((a, b) => a.code.localeCompare(b.code));
        handlers.onPermissions(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.permissions)
    )
  );

  let latestRawUsers: UserRecord[] = [];
  let latestResets: Array<{ id: string; username: string; requestedAt: string }> = [];
  let latestSelfUser: UserRecord | null = null;
  let latestTeamUsers: UserRecord[] = [];

  const emitUsers = () => {
    const source = isAdmin
      ? latestRawUsers
      : isManager
        ? (() => {
            const map = new Map<string, UserRecord>();
            for (const u of [...(latestSelfUser ? [latestSelfUser] : []), ...latestTeamUsers]) {
              map.set(u.id, u);
            }
            return Array.from(map.values());
          })()
        : latestSelfUser
          ? [latestSelfUser]
          : [];
    if (source.length > 0 || isAdmin) {
      handlers.onUsers(normalizeUsersWithResets(source, latestResets));
    }
  };

  if (isAdmin) {
    unsubs.push(
      onSnapshot(
        query(collection(db, COLS.users), limit(200)),
        (snap) => {
          latestRawUsers = snap.docs.map((d) => d.data() as UserRecord);
          emitUsers();
        },
        (err) => reportError(err, OperationType.LIST, COLS.users)
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, COLS.passwordResets), where('status', '==', 'OPEN'), limit(50)),
        (snap) => {
          latestResets = snap.docs.map(
            (d) => d.data() as { id: string; username: string; requestedAt: string }
          );
          if (latestRawUsers.length > 0) emitUsers();
        },
        (err) => reportError(err, OperationType.LIST, COLS.passwordResets)
      )
    );
  } else if (isManager) {
    unsubs.push(
      onSnapshot(
        query(collection(db, COLS.users), where('managerId', '==', actor.id), limit(100)),
        (snap) => {
          latestTeamUsers = snap.docs.map((d) => d.data() as UserRecord);
          emitUsers();
        },
        (err) => reportError(err, OperationType.LIST, COLS.users)
      )
    );
    unsubs.push(
      onSnapshot(
        doc(db, COLS.users, actor.id),
        (snap) => {
          if (snap.exists()) {
            latestSelfUser = snap.data() as UserRecord;
            emitUsers();
          }
        },
        (err) => reportError(err, OperationType.GET, `${COLS.users}/${actor.id}`)
      )
    );
  } else {
    unsubs.push(
      onSnapshot(
        doc(db, COLS.users, actor.id),
        (snap) => {
          if (snap.exists()) {
            latestSelfUser = snap.data() as UserRecord;
            emitUsers();
          }
        },
        (err) => reportError(err, OperationType.GET, `${COLS.users}/${actor.id}`)
      )
    );
  }

  return () => {
    for (const unsub of unsubs) {
      unsub();
    }
  };
}

/**
 * Bounded real-time listeners ONLY for live operational collections:
 * - fm_live_positions (Live Map telemetry)
 * - fm_missions (approvals & status transitions)
 * - fm_notifications (unread badge & inbox)
 * Intentionally excludes fm_attendance & fm_audit_logs to stay well inside
 * Firestore free-tier daily read/push quotas.
 */
export function subscribeOperationsFromDatabase(
  actor: Pick<UserRecord, 'id' | 'role'>,
  handlers: {
    onLivePositions: (items: LiveEmployeeState[]) => void;
    onMissions: (items: MissionRecord[]) => void;
    onNotifications: (items: NotificationItem[]) => void;
    onError?: (err: Error) => void;
  }
): () => void {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';
  const unsubs: Array<() => void> = [];

  const reportError = (err: unknown, op: OperationType, path: string) => {
    try {
      handleFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  const liveQuery = isAdmin
    ? query(collection(db, COLS.livePositions), limit(200))
    : isManager
      ? query(collection(db, COLS.livePositions), where('managerId', '==', actor.id), limit(100))
      : query(collection(db, COLS.livePositions), where('employeeId', '==', actor.id), limit(10));

  unsubs.push(
    onSnapshot(
      liveQuery,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as LiveEmployeeState);
        handlers.onLivePositions(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.livePositions)
    )
  );

  const missionsQuery = isAdmin
    ? query(collection(db, COLS.missions), limit(150))
    : isManager
      ? query(collection(db, COLS.missions), where('managerId', '==', actor.id), limit(100))
      : query(collection(db, COLS.missions), where('employeeId', '==', actor.id), limit(50));

  unsubs.push(
    onSnapshot(
      missionsQuery,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as MissionRecord);
        items.sort((a, b) => (b.scheduledStartAt || '').localeCompare(a.scheduledStartAt || ''));
        handlers.onMissions(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.missions)
    )
  );

  const notificationsQuery =
    isAdmin || isManager
      ? query(collection(db, COLS.notifications), limit(50))
      : query(collection(db, COLS.notifications), where('recipientId', '==', actor.id), limit(40));

  unsubs.push(
    onSnapshot(
      notificationsQuery,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as NotificationItem);
        items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        handlers.onNotifications(items);
      },
      (err) => reportError(err, OperationType.LIST, COLS.notifications)
    )
  );

  return () => {
    for (const unsub of unsubs) {
      unsub();
    }
  };
}

export interface AttendancePageResult {
  items: AttendanceEvent[];
  lastCursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
  usedFallbackFilter: boolean;
}

/**
 * Targeted, paginated attendance query by server ISO date bounds.
 * Falls back cleanly to a bounded single-field query if a composite index
 * is not yet provisioned for manager/employee scoped ranges.
 */
export async function queryAttendanceByDateRange(
  actor: Pick<UserRecord, 'id' | 'role'>,
  options: {
    fromIso?: string;
    toIso?: string;
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | null;
  }
): Promise<AttendancePageResult> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';
  const pageSize = Math.min(Math.max(options.pageSize ?? 50, 10), 200);

  const buildConstraints = () => {
    const constraints: Array<ReturnType<typeof where> | ReturnType<typeof orderBy> | ReturnType<typeof limit> | ReturnType<typeof startAfter>> = [];
    if (!isAdmin) {
      constraints.push(where(isManager ? 'managerId' : 'userId', '==', actor.id));
    }
    if (options.fromIso) {
      constraints.push(where('recordedAtServer', '>=', options.fromIso));
    }
    if (options.toIso) {
      constraints.push(where('recordedAtServer', '<=', options.toIso));
    }
    constraints.push(orderBy('recordedAtServer', 'desc'));
    if (options.cursor) {
      constraints.push(startAfter(options.cursor));
    }
    constraints.push(limit(pageSize + 1));
    return constraints;
  };

  try {
    const q = query(collection(db, COLS.attendance), ...buildConstraints());
    const snap = await getDocs(q);
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = docs.map((d) => d.data() as AttendanceEvent);
    return {
      items,
      lastCursor: docs.length > 0 ? docs[docs.length - 1] : null,
      hasMore,
      usedFallbackFilter: false,
    };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    // Graceful fallback when composite index is missing for non-admin scoped queries
    if (code === 'failed-precondition' || /index/i.test(String(err))) {
      const fallbackQ = isAdmin
        ? query(collection(db, COLS.attendance), limit(250))
        : query(
            collection(db, COLS.attendance),
            where(isManager ? 'managerId' : 'userId', '==', actor.id),
            limit(200)
          );
      const snap = await getDocs(fallbackQ);
      const all = snap.docs
        .map((d) => d.data() as AttendanceEvent)
        .filter((a) => {
          if (options.fromIso && a.recordedAtServer < options.fromIso) return false;
          if (options.toIso && a.recordedAtServer > options.toIso) return false;
          return true;
        })
        .sort((a, b) => b.recordedAtServer.localeCompare(a.recordedAtServer));
      return {
        items: all,
        lastCursor: null,
        hasMore: false,
        usedFallbackFilter: true,
      };
    }
    handleFirestoreError(err, OperationType.LIST, COLS.attendance);
  }
}

/**
 * Lightweight targeted refetch for attendance records after a write or offline sync
 * so the app avoids re-reading all 13 collections.
 */
export async function refreshAttendanceSlice(
  actor: Pick<UserRecord, 'id' | 'role'>
): Promise<AttendanceEvent[]> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';
  const q = isAdmin
    ? query(collection(db, COLS.attendance), limit(200))
    : isManager
      ? query(collection(db, COLS.attendance), where('managerId', '==', actor.id), limit(100))
      : query(collection(db, COLS.attendance), where('userId', '==', actor.id), limit(100));
  try {
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as AttendanceEvent);
    items.sort((a, b) => b.recordedAtServer.localeCompare(a.recordedAtServer));
    return items;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, COLS.attendance);
  }
}

// --- Admin CRUD: Users ---
export async function adminCreateUser(
  authUid: string,
  actor: UserRecord,
  input: {
    fullNameEn: string;
    fullNameAr: string;
    username: string;
    password: string;
    employeeCode: string;
    mobileNumber: string;
    email: string;
    role: string;
    workerCategory: WorkerCategoryCode;
    status: UserStatus;
    departmentCode?: string;
    departmentNameAr?: string;
    departmentNameEn?: string;
    jobTitleId?: string | null;
    jobTitleCode?: string | null;
    jobTitleNameAr?: string | null;
    jobTitleNameEn?: string | null;
    managerId: string | null;
    preferredLocale: AppLocale;
    customPermissions: string[];
  },
  existingUsers: UserRecord[]
): Promise<UserRecord> {
  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw new Error('Username must be 3–40 chars (lowercase letters, numbers, dot, dash, or underscore).');
  }
  if (input.password.length < 8) {
    throw new Error('Password is required (minimum 8 characters).');
  }
  if (existingUsers.some((u) => u.username.toLowerCase() === username)) {
    throw new Error('Username is already taken.');
  }
  const existingMapSnap = await getDoc(doc(db, COLS.usernames, username));
  if (existingMapSnap.exists()) {
    throw new Error('Username is already registered.');
  }
  const mobile = input.mobileNumber.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobile)) {
    throw new Error('Mobile number must be valid E.164 format (e.g. +201012345678).');
  }
  if (existingUsers.some((u) => u.mobileNumber === mobile)) {
    throw new Error('Mobile number is already registered.');
  }
  const employeeCode = input.employeeCode.trim().toUpperCase();
  if (employeeCode.length < 2) {
    throw new Error('Employee code must be at least 2 characters.');
  }
  if (existingUsers.some((u) => u.employeeCode.toUpperCase() === employeeCode)) {
    throw new Error('Employee code already exists.');
  }
  const email = (input.email.trim() || `${username}@mecg.eg`).toLowerCase();
  if (existingUsers.some((u) => u.email.toLowerCase() === email)) {
    throw new Error('Email is already registered.');
  }

  const userId = `u-${makeUuidShort()}`;
  const authEmail = makeInternalAuthEmail(userId);
  const newAuthUid = await provisionAuthUserWithPassword(authEmail, input.password);
  const nowIso = new Date().toISOString();

  const newUser: UserRecord = {
    id: userId,
    authUid: newAuthUid,
    username,
    employeeCode: employeeCode.slice(0, 32),
    fullNameAr: (input.fullNameAr.trim() || input.fullNameEn.trim()).slice(0, 160),
    fullNameEn: (input.fullNameEn.trim() || input.fullNameAr.trim()).slice(0, 160),
    mobileNumber: mobile,
    email,
    role: input.role,
    workerCategory: input.workerCategory,
    departmentCode: (input.departmentCode?.trim().toUpperCase() || 'FIELD_OPS').slice(0, 32),
    departmentNameAr: (input.departmentNameAr?.trim() || input.departmentNameEn?.trim() || 'العمليات الميدانية').slice(0, 160),
    departmentNameEn: (input.departmentNameEn?.trim() || input.departmentNameAr?.trim() || 'Field Operations').slice(0, 160),
    jobTitleId: input.jobTitleId?.trim() || null,
    jobTitleCode: input.jobTitleCode?.trim().toUpperCase().slice(0, 32) || null,
    jobTitleNameAr: input.jobTitleNameAr?.trim().slice(0, 160) || null,
    jobTitleNameEn: input.jobTitleNameEn?.trim().slice(0, 160) || null,
    managerId: input.managerId || null,
    preferredLocale: input.preferredLocale,
    status: input.status,
    biometricEnrolled: false,
    strongBoxBacked: false,
    deviceId: `dev-${makeUuidShort()}`,
    deviceModel: 'Web / Mobile Browser',
    deviceRevokedAt: null,
    lastSeenAt: nowIso,
    customPermissions: input.customPermissions.slice(0, 60),
    hasPassword: true,
  };

  const batch = writeBatch(db);
  batch.set(doc(db, COLS.users, newUser.id), stripUndefined(newUser as unknown as Record<string, unknown>));
  batch.set(doc(db, COLS.usernames, username), {
    username,
    userId: newUser.id,
    authEmail,
    updatedAt: nowIso,
  });
  batch.set(doc(db, COLS.authLinks, newAuthUid), {
    uid: newAuthUid,
    userId: newUser.id,
    email: newUser.email,
    role: newUser.role,
    status: newUser.status,
    updatedAt: nowIso,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLS.users}/${newUser.id}`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'USER_CREATED',
    'users',
    newUser.employeeCode,
    `إضافة المستخدم ${newUser.fullNameAr} (@${newUser.username}) بدور ${newUser.role}.`,
    `Created user ${newUser.fullNameEn} (@${newUser.username}) with role ${newUser.role}.`
  );

  return newUser;
}

export async function adminUpdateUser(
  authUid: string,
  actor: UserRecord,
  target: UserRecord,
  patch: Partial<UserRecord> & { password?: string },
  existingUsers: UserRecord[]
): Promise<UserRecord> {
  const nextUsername = patch.username ? normalizeUsername(patch.username) : target.username;
  if (!/^[a-z0-9._-]{3,40}$/.test(nextUsername)) {
    throw new Error('Username must be 3–40 chars (lowercase letters, numbers, dot, dash, or underscore).');
  }
  if (existingUsers.some((u) => u.id !== target.id && u.username.toLowerCase() === nextUsername)) {
    throw new Error('Username is already taken by another user.');
  }
  const nextMobile = (patch.mobileNumber ?? target.mobileNumber).trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(nextMobile)) {
    throw new Error('Mobile number must be valid E.164 format (e.g. +201012345678).');
  }
  if (existingUsers.some((u) => u.id !== target.id && u.mobileNumber === nextMobile)) {
    throw new Error('Mobile number already used by another user.');
  }
  const nextEmail = (patch.email ?? target.email).trim().toLowerCase();
  if (existingUsers.some((u) => u.id !== target.id && u.email.toLowerCase() === nextEmail)) {
    throw new Error('Email already used by another user.');
  }
  if (patch.password && patch.password.length > 0 && patch.password.length < 8) {
    throw new Error('New password must be at least 8 characters.');
  }

  if (target.role === 'SUPER_ADMIN' && patch.role && patch.role !== 'SUPER_ADMIN') {
    const adminCount = existingUsers.filter((u) => u.role === 'SUPER_ADMIN').length;
    if (adminCount <= 1) {
      throw new Error('Cannot remove the last SUPER_ADMIN user.');
    }
  }
  const nextEmployeeCode = (patch.employeeCode ?? target.employeeCode).trim().toUpperCase().slice(0, 32);
  if (nextEmployeeCode.length < 2) {
    throw new Error('Employee code must be at least 2 characters.');
  }
  const isEditingSelf =
    target.id === actor.id || (Boolean(target.authUid) && target.authUid === authUid);
  if (isEditingSelf && patch.status && patch.status !== 'ACTIVE') {
    throw new Error('Cannot deactivate or suspend the currently active Super Admin session.');
  }
  if (isEditingSelf && patch.role && patch.role !== actor.role) {
    throw new Error('Cannot change the role of your own active session.');
  }

  const nowIso = new Date().toISOString();
  const existingMapSnap = await getDoc(doc(db, COLS.usernames, target.username));
  let authEmail = existingMapSnap.exists()
    ? String((existingMapSnap.data() as { authEmail?: string }).authEmail ?? makeInternalAuthEmail(target.id))
    : makeInternalAuthEmail(target.id);
  let nextAuthUid = target.authUid ?? null;
  const oldAuthUid = target.authUid ?? null;
  let passwordChanged = false;

  if (patch.password && patch.password.length >= 8) {
    if (isEditingSelf && auth.currentUser && auth.currentUser.uid === authUid) {
      // Update currently signed-in admin password in place so their active authUid & fm_auth_links doc stay intact
      try {
        await updatePassword(auth.currentUser, patch.password);
        nextAuthUid = auth.currentUser.uid;
        if (auth.currentUser.email) {
          authEmail = auth.currentUser.email;
        }
        passwordChanged = true;
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : '';
        if (code === 'auth/requires-recent-login') {
          throw new Error('For security, please sign out and sign back in before changing your own password.');
        }
        throw err;
      }
    } else {
      // Rotate auth handle for other users so new password takes effect immediately without affecting Admin session
      authEmail = makeInternalAuthEmail(target.id, target.authUid ? makeUuidShort() : undefined);
      nextAuthUid = await provisionAuthUserWithPassword(authEmail, patch.password);
      passwordChanged = true;
    }
  }

  const { password: _ignoredPassword, ...userPatch } = patch;
  void _ignoredPassword;

  const nextFullNameEn = (patch.fullNameEn ?? target.fullNameEn).trim() || target.fullNameEn;
  const nextFullNameAr = (patch.fullNameAr ?? target.fullNameAr).trim() || nextFullNameEn;

  const updated: UserRecord = {
    ...target,
    ...userPatch,
    fullNameEn: nextFullNameEn.slice(0, 160),
    fullNameAr: nextFullNameAr.slice(0, 160),
    authUid: nextAuthUid,
    username: nextUsername,
    mobileNumber: nextMobile,
    email: nextEmail,
    employeeCode: nextEmployeeCode,
    departmentCode: (
      userPatch.departmentCode !== undefined ? userPatch.departmentCode : target.departmentCode || 'FIELD_OPS'
    )
      .trim()
      .toUpperCase()
      .slice(0, 32),
    departmentNameAr: (
      userPatch.departmentNameAr !== undefined ? userPatch.departmentNameAr : target.departmentNameAr || 'العمليات الميدانية'
    )
      .trim()
      .slice(0, 160),
    departmentNameEn: (
      userPatch.departmentNameEn !== undefined ? userPatch.departmentNameEn : target.departmentNameEn || 'Field Operations'
    )
      .trim()
      .slice(0, 160),
    jobTitleId:
      userPatch.jobTitleId !== undefined
        ? userPatch.jobTitleId?.trim() || null
        : target.jobTitleId ?? null,
    jobTitleCode:
      userPatch.jobTitleCode !== undefined
        ? userPatch.jobTitleCode?.trim().toUpperCase().slice(0, 32) || null
        : target.jobTitleCode ?? null,
    jobTitleNameAr:
      userPatch.jobTitleNameAr !== undefined
        ? userPatch.jobTitleNameAr?.trim().slice(0, 160) || null
        : target.jobTitleNameAr ?? null,
    jobTitleNameEn:
      userPatch.jobTitleNameEn !== undefined
        ? userPatch.jobTitleNameEn?.trim().slice(0, 160) || null
        : target.jobTitleNameEn ?? null,
    customPermissions: (patch.customPermissions ?? target.customPermissions ?? []).slice(0, 60),
    hasPassword: passwordChanged ? true : Boolean(target.hasPassword || nextAuthUid),
    passwordResetRequestedAt: passwordChanged ? null : target.passwordResetRequestedAt ?? null,
    lastSeenAt: nowIso,
  };

  const batch = writeBatch(db);
  batch.set(doc(db, COLS.users, updated.id), stripUndefined(updated as unknown as Record<string, unknown>));

  if (nextUsername !== target.username) {
    batch.delete(doc(db, COLS.usernames, target.username));
  }
  batch.set(doc(db, COLS.usernames, nextUsername), {
    username: nextUsername,
    userId: updated.id,
    authEmail,
    updatedAt: nowIso,
  });

  if (!isEditingSelf && passwordChanged && oldAuthUid && oldAuthUid !== nextAuthUid) {
    batch.delete(doc(db, COLS.authLinks, oldAuthUid));
  }
  if (nextAuthUid) {
    batch.set(doc(db, COLS.authLinks, nextAuthUid), {
      uid: nextAuthUid,
      userId: updated.id,
      email: updated.email,
      role: updated.role,
      status: updated.status,
      updatedAt: nowIso,
    });
  }

  if (passwordChanged) {
    const openResetSnap = await getDocs(
      query(collection(db, COLS.passwordResets), where('username', '==', nextUsername), limit(20))
    ).catch(() => null);
    if (openResetSnap) {
      for (const d of openResetSnap.docs) {
        batch.update(d.ref, { status: 'RESOLVED', resolvedAt: nowIso });
      }
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.users}/${updated.id}`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'USER_UPDATED',
    'users',
    updated.employeeCode,
    `تعديل بيانات وصلاحيات المستخدم ${updated.fullNameAr} (@${updated.username}).`,
    `Updated user ${updated.fullNameEn} (@${updated.username}) and credentials/permissions.`
  );

  return updated;
}

export async function adminDeleteUser(
  authUid: string,
  actor: UserRecord,
  target: UserRecord,
  existingUsers: UserRecord[]
): Promise<void> {
  if (target.id === actor.id) {
    throw new Error('Cannot delete the currently active user account.');
  }
  if (target.role === 'SUPER_ADMIN' && existingUsers.filter((u) => u.role === 'SUPER_ADMIN').length <= 1) {
    throw new Error('Cannot delete the last SUPER_ADMIN user.');
  }

  const batch = writeBatch(db);
  batch.delete(doc(db, COLS.users, target.id));
  batch.delete(doc(db, COLS.usernames, target.username));
  if (target.authUid) {
    batch.delete(doc(db, COLS.authLinks, target.authUid));
  }
  batch.delete(doc(db, COLS.livePositions, target.id));

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.users}/${target.id}`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'USER_DELETED',
    'users',
    target.employeeCode,
    `حذف المستخدم ${target.fullNameAr} (${target.employeeCode}).`,
    `Deleted user ${target.fullNameEn} (${target.employeeCode}).`
  );
}

// --- Admin CRUD: Roles ---
export async function adminCreateRole(
  authUid: string,
  actor: UserRecord,
  input: { code: string; nameEn: string; nameAr: string; hierarchyLevel: number },
  existingRoles: RoleDefinition[]
): Promise<RoleDefinition> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!code || (!input.nameEn.trim() && !input.nameAr.trim())) {
    throw new Error('Role code and name are required.');
  }
  if (existingRoles.some((r) => r.code === code)) {
    throw new Error('Role code already exists.');
  }
  const role: RoleDefinition = {
    id: `role-${makeUuidShort()}`,
    code,
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 160),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 160),
    hierarchyLevel: Math.max(1, Math.min(100, Math.round(input.hierarchyLevel || 20))),
    isSystem: false,
    permissions: [],
  };
  try {
    await setDoc(doc(db, COLS.roles, role.id), role);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.roles}/${role.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'ROLE_CREATED',
    'roles',
    role.code,
    `إنشاء دور جديد: ${role.nameAr} (${role.code}).`,
    `Created role ${role.nameEn} (${role.code}).`
  );
  return role;
}

export async function adminUpdateRole(
  authUid: string,
  actor: UserRecord,
  role: RoleDefinition,
  patch: { nameEn: string; nameAr: string; hierarchyLevel: number; permissions: RoleDefinition['permissions'] }
): Promise<RoleDefinition> {
  const updated: RoleDefinition = {
    ...role,
    nameEn: (patch.nameEn.trim() || role.nameEn).slice(0, 160),
    nameAr: (patch.nameAr.trim() || role.nameAr).slice(0, 160),
    hierarchyLevel: Math.max(1, Math.min(100, Math.round(patch.hierarchyLevel))),
    permissions: patch.permissions.slice(0, 60),
  };
  try {
    await setDoc(doc(db, COLS.roles, updated.id), updated);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.roles}/${updated.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'ROLE_UPDATED',
    'roles',
    updated.code,
    `تعديل الدور ${updated.nameAr} (${updated.permissions.length} صلاحيات).`,
    `Updated role ${updated.nameEn} (${updated.permissions.length} permissions).`
  );
  return updated;
}

export async function adminDeleteRole(
  authUid: string,
  actor: UserRecord,
  role: RoleDefinition,
  users: UserRecord[]
): Promise<void> {
  if (role.code === 'SUPER_ADMIN') {
    throw new Error('SUPER_ADMIN role cannot be deleted.');
  }
  const assignedCount = users.filter((u) => u.role === role.code).length;
  if (assignedCount > 0) {
    throw new Error(`Cannot delete role "${role.code}" while ${assignedCount} user(s) are assigned to it.`);
  }
  try {
    await deleteDoc(doc(db, COLS.roles, role.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.roles}/${role.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'ROLE_DELETED',
    'roles',
    role.code,
    `حذف الدور ${role.nameAr} (${role.code}).`,
    `Deleted role ${role.nameEn} (${role.code}).`
  );
}

// --- Admin CRUD: Permissions ---
export async function adminSavePermission(
  authUid: string,
  actor: UserRecord,
  existing: PermissionRecord | null,
  input: { code: string; domain: string; nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string },
  allPermissions: PermissionRecord[]
): Promise<PermissionRecord> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!code || (!input.nameEn.trim() && !input.nameAr.trim())) {
    throw new Error('Permission code and name are required.');
  }
  if (allPermissions.some((p) => p.code === code && p.id !== existing?.id)) {
    throw new Error('Permission code already exists.');
  }
  const perm: PermissionRecord = {
    id: existing?.id ?? `perm-${makeUuidShort()}`,
    code,
    domain: (input.domain.trim() || 'general').toLowerCase().slice(0, 64),
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 160),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 160),
    descriptionAr: input.descriptionAr.slice(0, 400),
    descriptionEn: input.descriptionEn.slice(0, 400),
  };
  try {
    await setDoc(doc(db, COLS.permissions, perm.id), perm);
  } catch (err) {
    handleFirestoreError(err, existing ? OperationType.UPDATE : OperationType.CREATE, `${COLS.permissions}/${perm.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    existing ? 'PERMISSION_UPDATED' : 'PERMISSION_CREATED',
    'permissions',
    perm.code,
    `${existing ? 'تعديل' : 'إضافة'} الصلاحية ${perm.nameAr} (${perm.code}).`,
    `${existing ? 'Updated' : 'Created'} permission ${perm.nameEn} (${perm.code}).`
  );
  return perm;
}

export async function adminDeletePermission(
  authUid: string,
  actor: UserRecord,
  perm: PermissionRecord,
  roles: RoleDefinition[],
  users: UserRecord[]
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, COLS.permissions, perm.id));
  for (const r of roles) {
    if (r.permissions.some((b) => b.permissionId === perm.id)) {
      batch.set(doc(db, COLS.roles, r.id), {
        ...r,
        permissions: r.permissions.filter((b) => b.permissionId !== perm.id),
      });
    }
  }
  for (const u of users) {
    if (u.customPermissions?.includes(perm.id)) {
      batch.update(doc(db, COLS.users, u.id), {
        customPermissions: u.customPermissions.filter((id) => id !== perm.id),
      });
    }
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.permissions}/${perm.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'PERMISSION_DELETED',
    'permissions',
    perm.code,
    `حذف الصلاحية ${perm.nameAr} وإزالتها من الأدوار والمستخدمين.`,
    `Deleted permission ${perm.nameEn} and stripped from role/user assignments.`
  );
}

// --- Team & Policies ---
export async function decidePendingUser(
  authUid: string,
  actor: UserRecord,
  target: UserRecord,
  decision: 'approve' | 'reject'
): Promise<void> {
  const nowIso = new Date().toISOString();
  const nextStatus: UserStatus = decision === 'approve' ? 'ACTIVE' : 'SUSPENDED';
  const batch = writeBatch(db);
  batch.update(doc(db, COLS.users, target.id), { status: nextStatus, lastSeenAt: nowIso });
  if (target.authUid) {
    batch.update(doc(db, COLS.authLinks, target.authUid), {
      status: nextStatus,
      updatedAt: nowIso,
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.users}/${target.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    decision === 'approve' ? 'USER_APPROVED' : 'USER_REJECTED',
    'users',
    target.employeeCode,
    decision === 'approve' ? `اعتماد حساب ${target.fullNameAr}.` : `رفض طلب ${target.fullNameAr}.`,
    decision === 'approve' ? `Approved account for ${target.fullNameEn}.` : `Rejected registration for ${target.fullNameEn}.`
  );
}

export async function revokeUserDevice(
  authUid: string,
  actor: UserRecord,
  target: UserRecord
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, COLS.users, target.id), {
      deviceRevokedAt: nowIso,
      biometricEnrolled: false,
      strongBoxBacked: false,
      lastSeenAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.users}/${target.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'DEVICE_REVOKED',
    'biometric_keys',
    target.deviceId ?? target.employeeCode,
    `إلغاء اعتماد جهاز ${target.fullNameAr}.`,
    `Revoked device binding for ${target.fullNameEn}.`
  );
}

export async function updateCategoryPolicy(
  authUid: string,
  actor: UserRecord,
  cat: WorkerCategoryPolicy,
  patch: Partial<WorkerCategoryPolicy>
): Promise<void> {
  const updated: WorkerCategoryPolicy = {
    ...cat,
    ...patch,
    movingPingIntervalSec: Math.max(5, Math.min(600, Math.round(patch.movingPingIntervalSec ?? cat.movingPingIntervalSec))),
    stationaryPingIntervalSec: Math.max(15, Math.min(1800, Math.round(patch.stationaryPingIntervalSec ?? cat.stationaryPingIntervalSec))),
    defaultGeofenceM: Math.max(25, Math.min(5000, Math.round(patch.defaultGeofenceM ?? cat.defaultGeofenceM))),
  };
  try {
    await setDoc(doc(db, COLS.categories, updated.code), updated);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.categories}/${updated.code}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'CATEGORY_POLICY_UPDATED',
    'worker_categories',
    updated.code,
    `تحديث سياسات فئة ${updated.nameAr}.`,
    `Updated tracking & proof policies for ${updated.nameEn}.`
  );
}

export async function updateMyLocalePref(user: UserRecord, _authUid: string, preferredLocale: AppLocale): Promise<void> {
  try {
    await updateDoc(doc(db, COLS.users, user.id), {
      preferredLocale,
      lastSeenAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.users}/${user.id}`);
  }
}

// --- Missions ---
export async function createMissionRecord(
  authUid: string,
  actor: UserRecord,
  input: {
    titleEn: string;
    titleAr: string;
    descriptionEn: string;
    descriptionAr: string;
    employeeId: string;
    managerId: string;
    destinationLat: number;
    destinationLng: number;
    destinationAddressAr: string;
    destinationAddressEn: string;
    geofenceRadiusM: number;
    priority: MissionPriority;
  }
): Promise<MissionRecord> {
  const now = new Date();
  const shortCode = makeUuidShort().slice(0, 6).toUpperCase();
  const id = `m-${makeUuidShort()}`;
  const isSelfApprove = actor.role === 'SUPER_ADMIN' || actor.role === 'DIRECT_MANAGER';
  const status: MissionStatus = isSelfApprove ? 'APPROVED' : 'PENDING_APPROVAL';
  const mission: MissionRecord = {
    id,
    referenceCode: `MSN-${now.getUTCFullYear()}-${shortCode}`,
    titleAr: (input.titleAr.trim() || input.titleEn.trim()).slice(0, 200),
    titleEn: (input.titleEn.trim() || input.titleAr.trim()).slice(0, 200),
    descriptionAr: input.descriptionAr.slice(0, 1000),
    descriptionEn: input.descriptionEn.slice(0, 1000),
    employeeId: input.employeeId,
    managerId: input.managerId,
    createdBy: actor.id,
    destinationLat: input.destinationLat,
    destinationLng: input.destinationLng,
    destinationAddressAr: input.destinationAddressAr.slice(0, 300),
    destinationAddressEn: input.destinationAddressEn.slice(0, 300),
    geofenceRadiusM: Math.max(25, Math.min(5000, Math.round(input.geofenceRadiusM))),
    priority: input.priority,
    status,
    scheduledStartAt: now.toISOString(),
    scheduledEndAt: new Date(now.getTime() + 4 * 3600_000).toISOString(),
    startedAt: null,
    completedAt: null,
    history: [
      {
        fromStatus: null,
        toStatus: status,
        changedBy: actor.id,
        reason: isSelfApprove ? 'Created and approved' : 'Submitted for approval',
        createdAt: now.toISOString(),
      },
    ],
  };

  try {
    await setDoc(doc(db, COLS.missions, mission.id), stripUndefined(mission as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `${COLS.missions}/${mission.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'MISSION_CREATED',
    'missions',
    mission.referenceCode,
    `إنشاء المهمة ${mission.referenceCode}.`,
    `Created mission ${mission.referenceCode}.`
  );
  return mission;
}

export async function transitionMission(
  authUid: string,
  actor: UserRecord,
  mission: MissionRecord,
  targetStatus: MissionStatus,
  reason: string
): Promise<MissionRecord> {
  const nowIso = new Date().toISOString();
  const updated: MissionRecord = {
    ...mission,
    status: targetStatus,
    startedAt: mission.startedAt ?? (targetStatus === 'EN_ROUTE' || targetStatus === 'IN_PROGRESS' ? nowIso : null),
    completedAt: targetStatus === 'COMPLETED' ? nowIso : mission.completedAt,
    history: [
      ...mission.history.slice(-49),
      {
        fromStatus: mission.status,
        toStatus: targetStatus,
        changedBy: actor.id,
        reason: reason.slice(0, 200),
        createdAt: nowIso,
      },
    ],
  };
  try {
    await setDoc(doc(db, COLS.missions, updated.id), stripUndefined(updated as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.missions}/${updated.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    `MISSION_${targetStatus}`,
    'missions',
    updated.referenceCode,
    `تحديث حالة المهمة ${updated.referenceCode} إلى ${targetStatus}.`,
    `Transitioned mission ${updated.referenceCode} to ${targetStatus}.`
  );
  return updated;
}

export interface BulkMissionPatch {
  status?: MissionStatus;
  priority?: MissionPriority;
  geofenceRadiusM?: number;
  employeeId?: string;
  managerId?: string;
  reason?: string;
}

/**
 * Updates multiple missions in Firestore writeBatch chunks (<= 400 writes per batch)
 * and appends a single consolidated audit log entry to conserve free-tier quota.
 */
export async function bulkUpdateMissions(
  authUid: string,
  actor: UserRecord,
  missions: MissionRecord[],
  patch: BulkMissionPatch
): Promise<{ updated: MissionRecord[]; skippedCount: number }> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const isManager = actor.role === 'DIRECT_MANAGER';
  if (!isAdmin && !isManager) {
    throw new Error('Only Super Admin or Direct Manager can bulk edit missions.');
  }

  const nowIso = new Date().toISOString();
  const updated: MissionRecord[] = [];
  let skippedCount = 0;

  for (const mission of missions) {
    const isTerminal =
      mission.status === 'COMPLETED' ||
      mission.status === 'CANCELLED' ||
      mission.status === 'REJECTED';

    // Match firestore.rules invariants before issuing the batch
    if (!isAdmin) {
      if (isTerminal || mission.managerId !== actor.id) {
        skippedCount++;
        continue;
      }
    }

    const nextStatus = patch.status ?? mission.status;
    const statusChanged = nextStatus !== mission.status;
    const nextGeofence =
      typeof patch.geofenceRadiusM === 'number' && Number.isFinite(patch.geofenceRadiusM)
        ? Math.max(25, Math.min(5000, Math.round(patch.geofenceRadiusM)))
        : mission.geofenceRadiusM;

    const nextMission: MissionRecord = {
      ...mission,
      status: nextStatus,
      priority: patch.priority ?? mission.priority,
      geofenceRadiusM: nextGeofence,
      employeeId: isAdmin && patch.employeeId ? patch.employeeId : mission.employeeId,
      managerId: isAdmin && patch.managerId ? patch.managerId : mission.managerId,
      startedAt:
        mission.startedAt ??
        (statusChanged && (nextStatus === 'EN_ROUTE' || nextStatus === 'IN_PROGRESS')
          ? nowIso
          : null),
      completedAt:
        statusChanged && nextStatus === 'COMPLETED' ? nowIso : mission.completedAt,
      history: statusChanged
        ? [
            ...mission.history.slice(-49),
            {
              fromStatus: mission.status,
              toStatus: nextStatus,
              changedBy: actor.id,
              reason: (
                patch.reason?.trim() ||
                `Bulk updated by ${actor.employeeCode}`
              ).slice(0, 200),
              createdAt: nowIso,
            },
          ]
        : mission.history,
    };

    updated.push(nextMission);
  }

  if (updated.length === 0) {
    return { updated: [], skippedCount };
  }

  const CHUNK_SIZE = 400;
  for (let i = 0; i < updated.length; i += CHUNK_SIZE) {
    const chunk = updated.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(
        doc(db, COLS.missions, item.id),
        stripUndefined(item as unknown as Record<string, unknown>)
      );
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, COLS.missions);
    }
  }

  const changedFields: string[] = [];
  if (patch.status) changedFields.push(`status=${patch.status}`);
  if (patch.priority) changedFields.push(`priority=${patch.priority}`);
  if (typeof patch.geofenceRadiusM === 'number') {
    changedFields.push(`geofence=${Math.round(patch.geofenceRadiusM)}m`);
  }
  if (isAdmin && patch.employeeId) changedFields.push(`assignee=${patch.employeeId}`);

  const fieldsSummary = changedFields.join(', ') || 'fields';
  await appendAuditLog(
    authUid,
    actor,
    'MISSIONS_BULK_UPDATED',
    'missions',
    `bulk-${updated.length}`,
    `تعديل جماعي لـ ${updated.length} مهمة (${fieldsSummary}).`,
    `Bulk updated ${updated.length} mission(s) (${fieldsSummary}).`
  );

  return { updated, skippedCount };
}

/**
 * Deletes multiple missions and their associated route trail docs in writeBatch chunks.
 * SUPER_ADMIN only (enforced by firestore.rules).
 */
export async function bulkDeleteMissions(
  authUid: string,
  actor: UserRecord,
  missions: MissionRecord[]
): Promise<{ deletedIds: string[] }> {
  if (actor.role !== 'SUPER_ADMIN') {
    throw new Error('Only Super Admin can delete missions.');
  }
  if (missions.length === 0) {
    return { deletedIds: [] };
  }

  // 2 deletes per mission (mission + optional trail doc) => 200 missions = 400 ops (< 500 batch limit)
  const CHUNK_SIZE = 200;
  const deletedIds: string[] = [];
  for (let i = 0; i < missions.length; i += CHUNK_SIZE) {
    const chunk = missions.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const mission of chunk) {
      batch.delete(doc(db, COLS.missions, mission.id));
      batch.delete(doc(db, COLS.missionTrails, mission.id));
    }
    try {
      await batch.commit();
      for (const mission of chunk) {
        deletedIds.push(mission.id);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, COLS.missions);
    }
  }

  const previewRefs = missions
    .slice(0, 5)
    .map((m) => m.referenceCode)
    .join(', ');
  const suffix = missions.length > 5 ? ` +${missions.length - 5}` : '';

  await appendAuditLog(
    authUid,
    actor,
    'MISSIONS_BULK_DELETED',
    'missions',
    `bulk-${deletedIds.length}`,
    `حذف جماعي لـ ${deletedIds.length} مهمة (${previewRefs}${suffix}).`,
    `Bulk deleted ${deletedIds.length} mission(s) (${previewRefs}${suffix}).`
  );

  return { deletedIds };
}

// --- Attendance (Egypt) ---
export async function recordAttendanceEvent(
  authUid: string,
  actor: UserRecord,
  subject: UserRecord,
  input: {
    eventType: 'CHECK_IN' | 'CHECK_OUT';
    missionId: string | null;
    lat: number;
    lng: number;
    accuracyM: number;
    addressLabelAr: string;
    addressLabelEn: string;
    weather: WeatherSnapshot;
    isMockLocation: boolean;
    photoProofName: string | null;
    photoProof?: {
      fileName: string;
      mimeType: 'image/jpeg' | 'image/webp';
      dataUrl: string;
      byteSize: number;
    } | null;
    capturedAtClient?: string;
    recordedAtServer?: string;
    verificationSource?: AttendanceVerificationSource;
    clockSkewSec?: number | null;
    anomalyFlags?: AttendanceAnomalyFlag[];
    syncState?: AttendanceSyncState;
    shiftId?: string | null;
    shiftCode?: string | null;
    shiftStatus?: ShiftComplianceStatus;
    lateMinutes?: number | null;
    earlyLeaveMinutes?: number | null;
    overtimeMinutes?: number | null;
    idempotencyKey?: string;
    notes: string;
    shiftDurationMinutes?: number;
  }
): Promise<AttendanceEvent> {
  const id = `att-${makeUuidShort()}`;
  const clientIso = input.capturedAtClient ?? new Date().toISOString();
  const serverIso = input.recordedAtServer ?? clientIso;
  const managerId = subject.managerId ?? 'u-admin-1';
  const anomalyFlags = (input.anomalyFlags ?? []).slice(0, 8);
  const hasSevereAnomaly =
    input.isMockLocation ||
    anomalyFlags.includes('MOCK_LOCATION') ||
    anomalyFlags.includes('IMPOSSIBLE_TRAVEL') ||
    anomalyFlags.includes('CLOCK_SKEW');
  const hasPhoto = Boolean(input.photoProof && input.photoProof.dataUrl);
  const resolvedSyncState: AttendanceSyncState = hasSevereAnomaly
    ? 'FLAGGED'
    : input.syncState ?? 'SYNCED';
  const record: AttendanceEvent = {
    id,
    idempotencyKey: input.idempotencyKey && input.idempotencyKey.length >= 8 ? input.idempotencyKey : makeUuid(),
    userId: subject.id,
    managerId,
    workerCategory: subject.workerCategory,
    missionId: input.missionId,
    eventType: input.eventType,
    lat: input.lat,
    lng: input.lng,
    accuracyM: Math.max(0, Math.min(10000, input.accuracyM)),
    addressLabelAr: input.addressLabelAr.slice(0, 300),
    addressLabelEn: input.addressLabelEn.slice(0, 300),
    distanceFromTargetM: null,
    withinGeofence: true,
    weather: input.weather,
    capturedAtClient: clientIso,
    recordedAtServer: serverIso,
    timezone: 'Africa/Cairo',
    isMockLocation: input.isMockLocation,
    syncState: resolvedSyncState,
    photoProofName: hasPhoto
      ? input.photoProof!.fileName.slice(0, 200)
      : input.photoProofName
        ? input.photoProofName.slice(0, 200)
        : null,
    ...(hasPhoto ? { photoProofId: id } : {}),
    verificationSource: input.verificationSource ?? 'CLIENT_FALLBACK',
    ...(input.clockSkewSec !== undefined && input.clockSkewSec !== null
      ? { clockSkewSec: Math.round(input.clockSkewSec) }
      : {}),
    ...(anomalyFlags.length > 0 ? { anomalyFlags } : {}),
    ...(input.shiftId ? { shiftId: input.shiftId.slice(0, 128) } : {}),
    ...(input.shiftCode ? { shiftCode: input.shiftCode.slice(0, 64) } : {}),
    ...(input.shiftStatus ? { shiftStatus: input.shiftStatus } : {}),
    ...(input.lateMinutes !== undefined && input.lateMinutes !== null
      ? { lateMinutes: Math.max(0, Math.round(input.lateMinutes)) }
      : {}),
    ...(input.earlyLeaveMinutes !== undefined && input.earlyLeaveMinutes !== null
      ? { earlyLeaveMinutes: Math.max(0, Math.round(input.earlyLeaveMinutes)) }
      : {}),
    ...(input.overtimeMinutes !== undefined && input.overtimeMinutes !== null
      ? { overtimeMinutes: Math.max(0, Math.round(input.overtimeMinutes)) }
      : {}),
    notes: input.notes.slice(0, 600),
    ...(input.shiftDurationMinutes !== undefined ? { shiftDurationMinutes: Math.round(input.shiftDurationMinutes) } : {}),
  };

  const livePos: LiveEmployeeState = {
    employeeId: subject.id,
    managerId,
    workerCategory: subject.workerCategory,
    missionId: input.missionId,
    lat: input.lat,
    lng: input.lng,
    speedMps: 0,
    bearingDeg: 0,
    batteryPct: 90,
    accuracyM: record.accuracyM,
    status: input.eventType === 'CHECK_IN' ? 'IN_PROGRESS' : 'STANDBY',
    lastWeatherTempC: input.weather.temperatureC,
    lastWeatherConditionAr: input.weather.conditionAr,
    lastWeatherConditionEn: input.weather.conditionEn,
    isSevereWeather: input.weather.isSevereAlert,
    isMockLocation: input.isMockLocation,
    withinGeofence: true,
    distanceFromTargetM: null,
    recordedAt: serverIso,
  };

  const batch = writeBatch(db);
  batch.set(doc(db, COLS.attendance, id), stripUndefined(record as unknown as Record<string, unknown>));
  batch.set(doc(db, COLS.livePositions, subject.id), stripUndefined(livePos as unknown as Record<string, unknown>));
  if (hasPhoto && input.photoProof) {
    const photoDoc: AttendancePhotoProof = {
      attendanceId: id,
      userId: subject.id,
      managerId,
      fileName: input.photoProof.fileName.slice(0, 160),
      mimeType: input.photoProof.mimeType,
      dataUrl: input.photoProof.dataUrl,
      byteSize: Math.min(90000, Math.max(1, Math.round(input.photoProof.byteSize))),
      createdAt: serverIso,
    };
    batch.set(
      doc(db, COLS.attendancePhotos, id),
      stripUndefined(photoDoc as unknown as Record<string, unknown>)
    );
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLS.attendance}/${id}`);
  }

  if (input.weather.isSevereAlert || hasSevereAnomaly) {
    const isMockOrAnomaly = hasSevereAnomaly;
    await createNotification(
      managerId,
      input.isMockLocation
        ? 'ANTI_MOCK_FLAGGED'
        : hasSevereAnomaly
          ? 'ATTENDANCE_ANOMALY_FLAGGED'
          : 'WEATHER_ALERT_CHECKIN',
      input.isMockLocation
        ? 'رصد موقع وهمي في سجل الحضور'
        : hasSevereAnomaly
          ? 'رصد ملاحظة تحقق في سجل الحضور'
          : 'تنبيه طقس قاسٍ عند تسجيل الحضور',
      input.isMockLocation
        ? 'Flagged Mock Location Detected'
        : hasSevereAnomaly
          ? 'Attendance Verification Anomaly Flagged'
          : 'Severe Weather Alert on Check-In',
      `${subject.fullNameAr} — ${input.addressLabelAr}${isMockOrAnomaly && anomalyFlags.length ? ` (${anomalyFlags.join(', ')})` : ''}.`,
      `${subject.fullNameEn} — ${input.addressLabelEn}${isMockOrAnomaly && anomalyFlags.length ? ` (${anomalyFlags.join(', ')})` : ''}.`,
      { managerId, actorId: actor.id }
    );
  }

  await appendAuditLog(
    authUid,
    actor,
    input.eventType === 'CHECK_IN' ? 'ATTENDANCE_CHECK_IN' : 'ATTENDANCE_CHECK_OUT',
    'attendance_events',
    id,
    `${input.eventType === 'CHECK_IN' ? 'تسجيل حضور' : 'تسجيل انصراف'} لـ ${subject.fullNameAr} داخل مصر.`,
    `${input.eventType === 'CHECK_IN' ? 'Check-in' : 'Check-out'} recorded for ${subject.fullNameEn} in Egypt.`
  );

  // Best-effort append to compact mission trail (1 doc per mission, bounded <= 250 pts)
  if (input.missionId) {
    void appendMissionTrailPoint(
      {
        missionId: input.missionId,
        employeeId: subject.id,
        managerId,
      },
      {
        lat: input.lat,
        lng: input.lng,
        recordedAt: serverIso,
        source: input.eventType,
        accuracyM: record.accuracyM,
        isMockLocation: input.isMockLocation,
        status: input.eventType === 'CHECK_IN' ? 'IN_PROGRESS' : 'STANDBY',
        labelAr:
          input.eventType === 'CHECK_IN'
            ? `حضور · ${input.addressLabelAr}`.slice(0, 140)
            : `انصراف · ${input.addressLabelAr}`.slice(0, 140),
        labelEn:
          input.eventType === 'CHECK_IN'
            ? `Check-In · ${input.addressLabelEn}`.slice(0, 140)
            : `Check-Out · ${input.addressLabelEn}`.slice(0, 140),
      }
    ).catch(() => undefined);
  }

  return record;
}

/**
 * Lazily fetches a single mission's historical GPS route trail (1 Firestore read only when opened).
 */
export async function getMissionTrail(
  missionId: string
): Promise<MissionTrailRecord | null> {
  try {
    const snap = await getDoc(doc(db, COLS.missionTrails, missionId));
    return snap.exists() ? (snap.data() as MissionTrailRecord) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${COLS.missionTrails}/${missionId}`);
  }
}

/**
 * Appends a single GPS checkpoint to a mission's compact trail document (max 250 points).
 * Keeps document size bounded (~15-25 KB) and avoids unbounded subcollection read costs.
 */
export async function appendMissionTrailPoint(
  missionMeta: {
    missionId: string;
    employeeId: string;
    managerId: string;
  },
  point: MissionTrailPoint
): Promise<MissionTrailRecord> {
  const ref = doc(db, COLS.missionTrails, missionMeta.missionId);
  const nowIso = new Date().toISOString();
  try {
    let saved: MissionTrailRecord | null = null;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const existingPoints = snap.exists()
        ? ((snap.data() as MissionTrailRecord).points ?? [])
        : [];
      const sanitizedPoint = stripUndefined(point as unknown as Record<string, unknown>) as unknown as MissionTrailPoint;
      const nextPoints = [...existingPoints, sanitizedPoint].slice(-250);
      saved = {
        missionId: missionMeta.missionId,
        employeeId: snap.exists()
          ? (snap.data() as MissionTrailRecord).employeeId
          : missionMeta.employeeId,
        managerId: snap.exists()
          ? (snap.data() as MissionTrailRecord).managerId
          : missionMeta.managerId,
        points: nextPoints,
        updatedAt: nowIso,
      };
      tx.set(ref, saved);
    });
    return saved!;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLS.missionTrails}/${missionMeta.missionId}`);
  }
}

/**
 * Lazily fetches a single attendance proof photo on demand (1 Firestore read only when viewed).
 */
export async function getAttendancePhotoProof(
  attendanceId: string
): Promise<AttendancePhotoProof | null> {
  try {
    const snap = await getDoc(doc(db, COLS.attendancePhotos, sanitizeId(attendanceId)));
    if (!snap.exists()) return null;
    return snap.data() as AttendancePhotoProof;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${COLS.attendancePhotos}/${attendanceId}`);
  }
}

export async function markNotificationReadById(id: string): Promise<void> {
  try {
    await updateDoc(doc(db, COLS.notifications, id), { readAt: new Date().toISOString() });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${COLS.notifications}/${id}`);
  }
}

// --- Admin CRUD: Registered Branches & Sites ---
export async function adminSaveBranch(
  authUid: string,
  actor: UserRecord,
  existing: BranchRecord | null,
  input: {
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
  },
  allBranches: BranchRecord[]
): Promise<BranchRecord> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-').slice(0, 32);
  if (code.length < 2) {
    throw new Error('Branch / site code must be at least 2 characters.');
  }
  if (!input.nameEn.trim() && !input.nameAr.trim()) {
    throw new Error('Branch / site name is required.');
  }
  if (allBranches.some((b) => b.code.toUpperCase() === code && b.id !== existing?.id)) {
    throw new Error('Branch / site code already exists.');
  }
  if (input.lat < 21.7 || input.lat > 31.8 || input.lng < 24.7 || input.lng > 37.0) {
    throw new Error('Coordinates must be within Egypt bounds.');
  }

  const validSiteTypes: BranchSiteType[] = ['HQ', 'BRANCH', 'SITE', 'WAREHOUSE', 'PROJECT'];
  const siteType: BranchSiteType =
    input.siteType && validSiteTypes.includes(input.siteType)
      ? input.siteType
      : (existing?.siteType ?? 'BRANCH');
  const cityAr = input.cityAr?.trim().slice(0, 100) || null;
  const cityEn = input.cityEn?.trim().slice(0, 100) || null;

  const branch: BranchRecord = {
    id: existing?.id ?? `br-${makeUuidShort()}`,
    code,
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 160),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 160),
    siteType,
    cityAr,
    cityEn,
    addressAr: (input.addressAr.trim() || input.nameAr.trim() || input.nameEn.trim()).slice(0, 300),
    addressEn: (input.addressEn.trim() || input.nameEn.trim() || input.nameAr.trim()).slice(0, 300),
    lat: Number(input.lat.toFixed(5)),
    lng: Number(input.lng.toFixed(5)),
    geofenceRadiusM: Math.max(25, Math.min(5000, Math.round(input.geofenceRadiusM || 150))),
    isActive: Boolean(input.isActive),
  };

  try {
    await setDoc(doc(db, COLS.branches, branch.id), stripUndefined(branch as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, existing ? OperationType.UPDATE : OperationType.CREATE, `${COLS.branches}/${branch.id}`);
  }

  await appendAuditLog(
    authUid,
    actor,
    existing ? 'BRANCH_UPDATED' : 'BRANCH_CREATED',
    'branches',
    branch.code,
    `${existing ? 'تحديث' : 'إضافة'} الفرع/الموقع ${branch.nameAr} (${branch.code}).`,
    `${existing ? 'Updated' : 'Created'} branch/site ${branch.nameEn} (${branch.code}).`
  );

  return branch;
}

export async function adminDeleteBranch(
  authUid: string,
  actor: UserRecord,
  branch: BranchRecord
): Promise<void> {
  try {
    await deleteDoc(doc(db, COLS.branches, branch.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.branches}/${branch.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'BRANCH_DELETED',
    'branches',
    branch.code,
    `حذف الفرع ${branch.nameAr} (${branch.code}).`,
    `Deleted branch ${branch.nameEn} (${branch.code}).`
  );
}

export async function adminSeedDefaultBranches(
  authUid: string,
  actor: UserRecord,
  existingBranches: BranchRecord[]
): Promise<number> {
  const existingIds = new Set(existingBranches.map((b) => b.id));
  const toCreate = DEFAULT_BRANCHES.filter((b) => !existingIds.has(b.id));
  if (toCreate.length === 0) return 0;

  const batch = writeBatch(db);
  for (const b of toCreate) {
    batch.set(doc(db, COLS.branches, b.id), b);
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, COLS.branches);
  }
  await appendAuditLog(
    authUid,
    actor,
    'BRANCHES_IMPORTED',
    'branches',
    'defaults',
    `استيراد ${toCreate.length} فروع افتراضية مسجلة.`,
    `Imported ${toCreate.length} default registered branches.`
  );
  return toCreate.length;
}

// --- Admin CRUD: Departments ---
export async function adminSaveDepartment(
  authUid: string,
  actor: UserRecord,
  existing: DepartmentRecord | null,
  input: {
    code: string;
    nameAr: string;
    nameEn: string;
    managerId: string | null;
    isActive: boolean;
  },
  allDepartments: DepartmentRecord[]
): Promise<DepartmentRecord> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_').slice(0, 32);
  if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
    throw new Error('Department code must be 2–32 chars (A-Z, 0-9, _, -).');
  }
  if (!input.nameEn.trim() && !input.nameAr.trim()) {
    throw new Error('Department name is required.');
  }
  if (allDepartments.some((d) => d.code.toUpperCase() === code && d.id !== existing?.id)) {
    throw new Error('Department code already exists.');
  }

  const department: DepartmentRecord = {
    id: existing?.id ?? `dept-${makeUuidShort()}`,
    code,
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 160),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 160),
    managerId: input.managerId?.trim() || null,
    isActive: Boolean(input.isActive),
  };

  try {
    await setDoc(doc(db, COLS.departments, department.id), department);
  } catch (err) {
    handleFirestoreError(
      err,
      existing ? OperationType.UPDATE : OperationType.CREATE,
      `${COLS.departments}/${department.id}`
    );
  }

  await appendAuditLog(
    authUid,
    actor,
    existing ? 'DEPARTMENT_UPDATED' : 'DEPARTMENT_CREATED',
    'departments',
    department.code,
    `${existing ? 'تحديث' : 'إضافة'} القسم ${department.nameAr} (${department.code}).`,
    `${existing ? 'Updated' : 'Created'} department ${department.nameEn} (${department.code}).`
  );

  return department;
}

export async function adminDeleteDepartment(
  authUid: string,
  actor: UserRecord,
  department: DepartmentRecord,
  users: UserRecord[]
): Promise<void> {
  const assignedCount = users.filter((u) => u.departmentCode === department.code).length;
  if (assignedCount > 0) {
    throw new Error(
      `Cannot delete department "${department.code}" while ${assignedCount} user(s) belong to it.`
    );
  }
  try {
    await deleteDoc(doc(db, COLS.departments, department.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.departments}/${department.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'DEPARTMENT_DELETED',
    'departments',
    department.code,
    `حذف القسم ${department.nameAr} (${department.code}).`,
    `Deleted department ${department.nameEn} (${department.code}).`
  );
}

export async function adminSeedDefaultDepartments(
  authUid: string,
  actor: UserRecord,
  existingDepartments: DepartmentRecord[]
): Promise<number> {
  const existingIds = new Set(existingDepartments.map((d) => d.id));
  const existingCodes = new Set(existingDepartments.map((d) => d.code.toUpperCase()));
  const toCreate = DEFAULT_DEPARTMENTS.filter(
    (d) => !existingIds.has(d.id) && !existingCodes.has(d.code.toUpperCase())
  );
  if (toCreate.length === 0) return 0;

  const batch = writeBatch(db);
  for (const d of toCreate) {
    batch.set(doc(db, COLS.departments, d.id), d);
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, COLS.departments);
  }
  await appendAuditLog(
    authUid,
    actor,
    'DEPARTMENTS_IMPORTED',
    'departments',
    'defaults',
    `استيراد ${toCreate.length} أقسام افتراضية.`,
    `Imported ${toCreate.length} default departments.`
  );
  return toCreate.length;
}

// --- Admin CRUD: Job Titles ---
export async function adminSaveJobTitle(
  authUid: string,
  actor: UserRecord,
  existing: JobTitleRecord | null,
  input: {
    code: string;
    nameAr: string;
    nameEn: string;
    departmentCode: string | null;
    isActive: boolean;
  },
  allJobTitles: JobTitleRecord[]
): Promise<JobTitleRecord> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_').slice(0, 32);
  if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
    throw new Error('Job title code must be 2–32 chars (A-Z, 0-9, _, -).');
  }
  if (!input.nameEn.trim() && !input.nameAr.trim()) {
    throw new Error('Job title name is required.');
  }
  if (allJobTitles.some((jt) => jt.code.toUpperCase() === code && jt.id !== existing?.id)) {
    throw new Error('Job title code already exists.');
  }

  const jobTitle: JobTitleRecord = {
    id: existing?.id ?? `jt-${makeUuidShort()}`,
    code,
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 160),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 160),
    departmentCode: input.departmentCode?.trim().toUpperCase().slice(0, 32) || null,
    isActive: Boolean(input.isActive),
  };

  try {
    await setDoc(doc(db, COLS.jobTitles, jobTitle.id), jobTitle);
  } catch (err) {
    handleFirestoreError(
      err,
      existing ? OperationType.UPDATE : OperationType.CREATE,
      `${COLS.jobTitles}/${jobTitle.id}`
    );
  }

  await appendAuditLog(
    authUid,
    actor,
    existing ? 'JOB_TITLE_UPDATED' : 'JOB_TITLE_CREATED',
    'job_titles',
    jobTitle.code,
    `${existing ? 'تحديث' : 'إضافة'} المسمى الوظيفي ${jobTitle.nameAr} (${jobTitle.code}).`,
    `${existing ? 'Updated' : 'Created'} job title ${jobTitle.nameEn} (${jobTitle.code}).`
  );

  return jobTitle;
}

export async function adminDeleteJobTitle(
  authUid: string,
  actor: UserRecord,
  jobTitle: JobTitleRecord,
  users: UserRecord[]
): Promise<void> {
  const assignedCount = users.filter(
    (u) => u.jobTitleId === jobTitle.id || u.jobTitleCode === jobTitle.code
  ).length;
  if (assignedCount > 0) {
    throw new Error(
      `Cannot delete job title "${jobTitle.code}" while ${assignedCount} user(s) are assigned to it.`
    );
  }
  try {
    await deleteDoc(doc(db, COLS.jobTitles, jobTitle.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.jobTitles}/${jobTitle.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'JOB_TITLE_DELETED',
    'job_titles',
    jobTitle.code,
    `حذف المسمى الوظيفي ${jobTitle.nameAr} (${jobTitle.code}).`,
    `Deleted job title ${jobTitle.nameEn} (${jobTitle.code}).`
  );
}

export async function adminSeedDefaultJobTitles(
  authUid: string,
  actor: UserRecord,
  existingJobTitles: JobTitleRecord[]
): Promise<number> {
  const existingIds = new Set(existingJobTitles.map((jt) => jt.id));
  const existingCodes = new Set(existingJobTitles.map((jt) => jt.code.toUpperCase()));
  const toCreate = DEFAULT_JOB_TITLES.filter(
    (jt) => !existingIds.has(jt.id) && !existingCodes.has(jt.code.toUpperCase())
  );
  if (toCreate.length === 0) return 0;

  const batch = writeBatch(db);
  for (const jt of toCreate) {
    batch.set(doc(db, COLS.jobTitles, jt.id), jt);
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, COLS.jobTitles);
  }
  await appendAuditLog(
    authUid,
    actor,
    'JOB_TITLES_IMPORTED',
    'job_titles',
    'defaults',
    `استيراد ${toCreate.length} مسميات وظيفية افتراضية.`,
    `Imported ${toCreate.length} default job titles.`
  );
  return toCreate.length;
}

// --- Admin Quick Action: Promote / Demote Direct Manager ---
export async function adminSetUserManagerRole(
  authUid: string,
  actor: UserRecord,
  target: UserRecord,
  nextRole: 'DIRECT_MANAGER' | 'EMPLOYEE',
  users: UserRecord[]
): Promise<UserRecord> {
  if (target.id === actor.id) {
    throw new Error('Cannot change the role of your own active session.');
  }
  if (target.role === 'SUPER_ADMIN') {
    throw new Error('Cannot demote a SUPER_ADMIN from the Managers tab.');
  }
  if (nextRole === 'EMPLOYEE') {
    const directReports = users.filter((u) => u.managerId === target.id).length;
    if (directReports > 0) {
      throw new Error(
        `Cannot demote "${target.fullNameEn}" while ${directReports} employee(s) report to them. Reassign their direct reports first.`
      );
    }
  }
  return adminUpdateUser(authUid, actor, target, { role: nextRole }, users);
}

// --- Admin CRUD: Shift Schedules (per Department or per Employee) ---
const VALID_WEEK_DAYS: WeekDayCode[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const TIME_24H_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export async function adminSaveShiftSchedule(
  authUid: string,
  actor: UserRecord,
  existing: ShiftScheduleRecord | null,
  input: {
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
    isOvernight?: boolean;
    isActive: boolean;
    notes?: string | null;
  },
  allShifts: ShiftScheduleRecord[]
): Promise<ShiftScheduleRecord> {
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-').slice(0, 64);
  if (!/^[A-Z0-9_-]{2,64}$/.test(code)) {
    throw new Error('Shift code must be 2–64 chars (A-Z, 0-9, _, -).');
  }
  if (!input.nameEn.trim() && !input.nameAr.trim()) {
    throw new Error('Shift name is required.');
  }
  if (allShifts.some((s) => s.code.toUpperCase() === code && s.id !== existing?.id)) {
    throw new Error('Shift code already exists.');
  }
  const startTime = input.startTime.trim();
  const endTime = input.endTime.trim();
  if (!TIME_24H_RE.test(startTime) || !TIME_24H_RE.test(endTime)) {
    throw new Error('Start and end times must use HH:MM (24-hour) format.');
  }

  const targetType: ShiftTargetType = input.targetType === 'EMPLOYEE' ? 'EMPLOYEE' : 'DEPARTMENT';
  const departmentCode =
    targetType === 'DEPARTMENT'
      ? input.departmentCode?.trim().toUpperCase().slice(0, 64) || null
      : null;
  const employeeId =
    targetType === 'EMPLOYEE' ? input.employeeId?.trim().slice(0, 128) || null : null;

  if (targetType === 'DEPARTMENT' && (!departmentCode || departmentCode.length < 2)) {
    throw new Error('Select a department for this shift schedule.');
  }
  if (targetType === 'EMPLOYEE' && !employeeId) {
    throw new Error('Select an employee for this shift schedule.');
  }

  const dedupedDays = Array.from(
    new Set(input.workingDays.filter((d): d is WeekDayCode => VALID_WEEK_DAYS.includes(d)))
  ).slice(0, 7);
  if (dedupedDays.length === 0) {
    throw new Error('Select at least one working day.');
  }

  const isOvernight =
    typeof input.isOvernight === 'boolean' ? input.isOvernight : endTime <= startTime;
  const gracePeriodMin = Math.max(0, Math.min(180, Math.round(Number(input.gracePeriodMin) || 0)));
  const notes = input.notes?.trim().slice(0, 300) || null;

  const shift: ShiftScheduleRecord = {
    id: existing?.id ?? `shift-${makeUuidShort()}`,
    code,
    nameAr: (input.nameAr.trim() || input.nameEn.trim()).slice(0, 120),
    nameEn: (input.nameEn.trim() || input.nameAr.trim()).slice(0, 120),
    targetType,
    departmentCode,
    employeeId,
    startTime,
    endTime,
    gracePeriodMin,
    workingDays: dedupedDays,
    isOvernight,
    isActive: Boolean(input.isActive),
    notes,
  };

  try {
    await setDoc(
      doc(db, COLS.shiftSchedules, shift.id),
      stripUndefined(shift as unknown as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(
      err,
      existing ? OperationType.UPDATE : OperationType.CREATE,
      `${COLS.shiftSchedules}/${shift.id}`
    );
  }

  await appendAuditLog(
    authUid,
    actor,
    existing ? 'SHIFT_UPDATED' : 'SHIFT_CREATED',
    'shift_schedules',
    shift.code,
    `${existing ? 'تحديث' : 'إضافة'} جدول الوردية ${shift.nameAr} (${shift.code}) — ${shift.startTime}–${shift.endTime}.`,
    `${existing ? 'Updated' : 'Created'} shift schedule ${shift.nameEn} (${shift.code}) — ${shift.startTime}–${shift.endTime}.`
  );

  return shift;
}

export async function adminDeleteShiftSchedule(
  authUid: string,
  actor: UserRecord,
  shift: ShiftScheduleRecord
): Promise<void> {
  try {
    await deleteDoc(doc(db, COLS.shiftSchedules, shift.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${COLS.shiftSchedules}/${shift.id}`);
  }
  await appendAuditLog(
    authUid,
    actor,
    'SHIFT_DELETED',
    'shift_schedules',
    shift.code,
    `حذف جدول الوردية ${shift.nameAr} (${shift.code}).`,
    `Deleted shift schedule ${shift.nameEn} (${shift.code}).`
  );
}

export async function adminSeedDefaultShiftSchedules(
  authUid: string,
  actor: UserRecord,
  existingShifts: ShiftScheduleRecord[]
): Promise<number> {
  const existingIds = new Set(existingShifts.map((s) => s.id));
  const existingCodes = new Set(existingShifts.map((s) => s.code.toUpperCase()));
  const toCreate = DEFAULT_SHIFT_SCHEDULES.filter(
    (s) => !existingIds.has(s.id) && !existingCodes.has(s.code.toUpperCase())
  );
  if (toCreate.length === 0) return 0;

  const batch = writeBatch(db);
  for (const s of toCreate) {
    batch.set(
      doc(db, COLS.shiftSchedules, s.id),
      stripUndefined(s as unknown as Record<string, unknown>)
    );
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, COLS.shiftSchedules);
  }
  await appendAuditLog(
    authUid,
    actor,
    'SHIFTS_IMPORTED',
    'shift_schedules',
    'defaults',
    `استيراد ${toCreate.length} جداول ورديات افتراضية.`,
    `Imported ${toCreate.length} default shift schedules.`
  );
  return toCreate.length;
}

// --- Public App Branding & Theme (fm_public/branding) ---
export async function getAppBranding(): Promise<AppBrandingConfig> {
  try {
    const snap = await getDoc(doc(db, COLS.publicStatus, 'branding'));
    if (!snap.exists()) return { ...DEFAULT_APP_BRANDING };
    return normalizeBranding(snap.data() as Partial<AppBrandingConfig>);
  } catch {
    return { ...DEFAULT_APP_BRANDING };
  }
}

export function subscribeAppBranding(
  onUpdate: (branding: AppBrandingConfig) => void
): () => void {
  return onSnapshot(
    doc(db, COLS.publicStatus, 'branding'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate({ ...DEFAULT_APP_BRANDING });
        return;
      }
      onUpdate(normalizeBranding(snap.data() as Partial<AppBrandingConfig>));
    },
    () => {
      // Non-blocking fallback if offline or branding doc not yet created
    }
  );
}

export async function adminSaveAppBranding(
  authUid: string,
  actor: UserRecord,
  input: Omit<AppBrandingConfig, 'updatedAt'>
): Promise<AppBrandingConfig> {
  const normalized = normalizeBranding({
    ...input,
    updatedAt: new Date().toISOString(),
  });

  if (normalized.logoDataUrl && normalized.logoDataUrl.length > 90000) {
    throw new Error('Logo image is too large (max ~85 KB encoded). Please use a smaller image or HTTPS URL.');
  }

  const payload = stripUndefined({
    appNameEn: normalized.appNameEn.slice(0, 60),
    appNameAr: normalized.appNameAr.slice(0, 60),
    sloganEn: normalized.sloganEn.slice(0, 120),
    sloganAr: normalized.sloganAr.slice(0, 120),
    logoDataUrl: normalized.logoDataUrl ?? null,
    primaryColor: normalized.primaryColor,
    primaryHoverColor: normalized.primaryHoverColor,
    accentSoftColor: normalized.accentSoftColor,
    canvasColor: normalized.canvasColor,
    updatedAt: normalized.updatedAt ?? new Date().toISOString(),
  });

  try {
    await setDoc(doc(db, COLS.publicStatus, 'branding'), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLS.publicStatus}/branding`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'APP_BRANDING_UPDATED',
    'branding',
    'branding',
    `تحديث هوية التطبيق: ${payload.appNameAr} (${payload.primaryColor}).`,
    `Updated app branding: ${payload.appNameEn} (${payload.primaryColor}).`
  );

  return normalizeBranding(payload as Partial<AppBrandingConfig>);
}

export async function getAppAbout(): Promise<AppAboutConfig> {
  try {
    const snap = await getDoc(doc(db, COLS.publicStatus, 'about'));
    if (!snap.exists()) return { ...DEFAULT_APP_ABOUT };
    return normalizeAbout(snap.data() as Partial<AppAboutConfig>);
  } catch {
    return { ...DEFAULT_APP_ABOUT };
  }
}

export async function adminSaveAppAbout(
  authUid: string,
  actor: UserRecord,
  input: Omit<AppAboutConfig, 'updatedAt'>
): Promise<AppAboutConfig> {
  if (actor.role !== 'SUPER_ADMIN') {
    throw new Error('Only Super Admin can update About information.');
  }

  const appName = input.appName.trim();
  const appVersion = input.appVersion.trim();
  const ownerName = input.ownerName.trim();
  const email = input.email.trim();

  if (appName.length < 1 || appName.length > 80) {
    throw new Error('App name must be between 1 and 80 characters.');
  }
  if (appVersion.length < 1 || appVersion.length > 32) {
    throw new Error('App version must be between 1 and 32 characters.');
  }
  if (ownerName.length < 1 || ownerName.length > 120) {
    throw new Error('Owner name must be between 1 and 120 characters.');
  }
  if (email.length < 5 || email.length > 160 || !ABOUT_EMAIL_REGEX.test(email)) {
    throw new Error('Please enter a valid email address.');
  }

  const payload = {
    appName,
    appVersion,
    ownerName,
    email,
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, COLS.publicStatus, 'about'), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${COLS.publicStatus}/about`);
  }

  await appendAuditLog(
    authUid,
    actor,
    'APP_ABOUT_UPDATED',
    'about',
    'about',
    `تحديث معلومات حول التطبيق: ${payload.appName} (${payload.appVersion}) - ${payload.ownerName}.`,
    `Updated app about info: ${payload.appName} (${payload.appVersion}) - ${payload.ownerName}.`
  );

  return normalizeAbout(payload);
}
