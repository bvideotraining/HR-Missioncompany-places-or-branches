import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import type {
  AttendanceEvent,
  BootstrapPayload,
  LiveEmployeeState,
  LocationPing,
  MissionPriority,
  MissionRecord,
  MissionStatus,
  PermissionRecord,
  PermissionScope,
  RoleCode,
  RoleDefinition,
  UserRecord,
  UserStatus,
  WorkerCategoryCode,
} from './src/types.ts';
import { CAIRO_SITES, loadState, saveState } from './server/store.ts';
import { DEFAULT_DEPARTMENTS, DEFAULT_JOB_TITLES } from './src/seedData.ts';
import { fetchWeatherSnapshot, getWeatherCacheSize, haversineMeters } from './server/weather.ts';
import {
  isInsideEgypt,
  quickDistanceKm,
  resolveEgyptPlaceLabel,
  searchEgyptLocalPlaces,
  type EgyptGeoPlaceKind,
  type EgyptGeoSearchResult,
} from './src/egyptGeo.ts';
import {
  RESET_TOKEN_TTL_MS,
  SESSION_TTL_MS,
  generateOpaqueToken,
  hashPassword,
  isValidUsername,
  normalizeUsername,
  sha256Hex,
  validatePasswordStrength,
  verifyPassword,
  type PasswordResetRecord,
  type SessionRecord,
} from './server/auth.ts';

const PORT = Number(process.env.PORT ?? 3000);
const app = express();
app.use(express.json({ limit: '1mb' }));

const state = loadState();
let telemetryRunning = true;

// Single-use biometric challenges (60s TTL) for interactive security testing
const biometricChallenges = new Map<
  string,
  { deviceId: string; nonceB64: string; expiresAtMs: number; used: boolean }
>();

// In-memory session store (keyed by sha256 hash of opaque Bearer token)
const sessions = new Map<string, SessionRecord>();
// In-memory single-use password reset tokens (keyed by sha256 hash)
const resetTokens = new Map<string, PasswordResetRecord>();

// Rate limit maps
const otpRateWindow = new Map<string, number[]>();
const authRateWindow = new Map<string, number[]>();

function checkRateLimit(key: string, maxAttempts: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (authRateWindow.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxAttempts) {
    authRateWindow.set(key, recent);
    return false;
  }
  recent.push(now);
  authRateWindow.set(key, recent);
  return true;
}

function getPrimaryAdmin(): UserRecord | undefined {
  return state.users.find((u) => u.role === 'SUPER_ADMIN' && u.status === 'ACTIVE') ?? state.users.find((u) => u.role === 'SUPER_ADMIN');
}

function getEffectiveEnvAdminPassword(): string {
  return String(process.env.SUPER_ADMIN_PASSWORD ?? '').trim();
}

function needsAdminSetup(): boolean {
  if (getEffectiveEnvAdminPassword().length > 0) return false;
  const admins = state.users.filter((u) => u.role === 'SUPER_ADMIN');
  return !admins.some((a) => Boolean(state.credentials[a.id]));
}

function sanitizeUser(u: UserRecord): UserRecord {
  const isEnvAdmin =
    getEffectiveEnvAdminPassword().length > 0 && u.id === getPrimaryAdmin()?.id;
  return {
    ...u,
    hasPassword: Boolean(state.credentials[u.id]) || isEnvAdmin,
    passwordResetRequestedAt: state.passwordResetRequests[u.id] ?? null,
  };
}

function verifyUserPassword(user: UserRecord, password: string): boolean {
  const envPass = getEffectiveEnvAdminPassword();
  if (envPass.length > 0 && user.id === getPrimaryAdmin()?.id) {
    const a = Buffer.from(password);
    const b = Buffer.from(envPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
    return false;
  }
  return verifyPassword(password, state.credentials[user.id]);
}

function createSession(userId: string): { token: string; expiresAt: string } {
  const token = generateOpaqueToken(32);
  const tokenHash = sha256Hex(token);
  const expiresAtMs = Date.now() + SESSION_TTL_MS;
  sessions.set(tokenHash, {
    tokenHash,
    userId,
    createdAt: new Date().toISOString(),
    expiresAtMs,
  });
  return { token, expiresAt: new Date(expiresAtMs).toISOString() };
}

function revokeUserSessions(userId: string) {
  for (const [hash, session] of sessions.entries()) {
    if (session.userId === userId) sessions.delete(hash);
  }
}

function extractBearerToken(req: Request): string | null {
  const auth = req.header('authorization') ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length >= 16 ? token : null;
}

function getAuthenticatedUserFromToken(token: string | null): UserRecord | null {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const session = sessions.get(tokenHash);
  if (!session) return null;
  if (Date.now() > session.expiresAtMs) {
    sessions.delete(tokenHash);
    return null;
  }
  const user = state.users.find((u) => u.id === session.userId);
  if (!user || user.status !== 'ACTIVE') {
    sessions.delete(tokenHash);
    return null;
  }
  return user;
}

interface ActorContext {
  actor: UserRecord;
  locale: 'ar' | 'en';
}

function resolveActor(req: Request): ActorContext | null {
  const token = extractBearerToken(req);
  const found = getAuthenticatedUserFromToken(token);
  if (!found) return null;
  const langHeader = String(req.header('accept-language') ?? found.preferredLocale).toLowerCase();
  const locale: 'ar' | 'en' = langHeader.startsWith('ar') ? 'ar' : 'en';
  return { actor: found, locale };
}

function requireAuth(req: Request, res: Response): ActorContext | null {
  const ctx = resolveActor(req);
  if (!ctx) {
    res.status(401).json({
      error: req.header('accept-language')?.toLowerCase().startsWith('ar')
        ? 'يلزم تسجيل الدخول للوصول إلى هذا المورد.'
        : 'Authentication required. Please sign in.',
    });
    return null;
  }
  return ctx;
}

function isManagerOf(actor: UserRecord, target: UserRecord): boolean {
  return actor.role === 'DIRECT_MANAGER' && target.managerId === actor.id;
}

function scopeUsers(actor: UserRecord): UserRecord[] {
  if (actor.role === 'SUPER_ADMIN') return state.users;
  if (actor.role === 'DIRECT_MANAGER') {
    return state.users.filter((u) => u.id === actor.id || u.managerId === actor.id);
  }
  return state.users.filter((u) => u.id === actor.id);
}

function scopeMissions(actor: UserRecord): MissionRecord[] {
  if (actor.role === 'SUPER_ADMIN') return state.missions;
  if (actor.role === 'DIRECT_MANAGER') {
    return state.missions.filter((m) => m.managerId === actor.id || m.employeeId === actor.id);
  }
  return state.missions.filter((m) => m.employeeId === actor.id);
}

function scopeAttendance(actor: UserRecord): AttendanceEvent[] {
  if (actor.role === 'SUPER_ADMIN') return state.attendance;
  if (actor.role === 'DIRECT_MANAGER') {
    const teamIds = new Set(scopeUsers(actor).map((u) => u.id));
    return state.attendance.filter((a) => teamIds.has(a.userId));
  }
  return state.attendance.filter((a) => a.userId === actor.id);
}

function scopeLivePositions(actor: UserRecord): LiveEmployeeState[] {
  if (actor.role === 'SUPER_ADMIN') return state.livePositions;
  if (actor.role === 'DIRECT_MANAGER') {
    const teamIds = new Set(scopeUsers(actor).map((u) => u.id));
    return state.livePositions.filter((p) => teamIds.has(p.employeeId));
  }
  return state.livePositions.filter((p) => p.employeeId === actor.id);
}

function appendAudit(
  actor: UserRecord | null,
  action: string,
  entityType: string,
  entityId: string,
  summaryAr: string,
  summaryEn: string,
  ipAddress = '127.0.0.1'
) {
  state.auditLogs.unshift({
    id: state.nextAuditId++,
    actorId: actor?.id ?? null,
    actorName: actor ? actor.fullNameEn : 'System',
    action,
    entityType,
    entityId,
    ipAddress,
    summaryAr,
    summaryEn,
    createdAt: new Date().toISOString(),
  });
  if (state.auditLogs.length > 200) state.auditLogs.length = 200;
}

function pushNotification(
  recipientId: string,
  eventType: string,
  titleAr: string,
  titleEn: string,
  bodyAr: string,
  bodyEn: string
) {
  const notif = {
    id: crypto.randomUUID(),
    recipientId,
    eventType,
    titleAr,
    titleEn,
    bodyAr,
    bodyEn,
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  state.notifications.unshift(notif);
  if (state.notifications.length > 80) state.notifications.length = 80;
  broadcastToManagers({ type: 'NOTIFICATION_CREATED', payload: notif });
}

// Track WebSocket manager clients along with their actor role for room scoping
interface ManagerSocketMeta {
  ws: WebSocket;
  actorId: string;
}
const managerClients = new Set<ManagerSocketMeta>();

function broadcastToManagers(event: Record<string, unknown>, employeeId?: string) {
  const msg = JSON.stringify(event);
  for (const client of managerClients) {
    if (client.ws.readyState !== WebSocket.OPEN) continue;
    if (employeeId) {
      const actor = state.users.find((u) => u.id === client.actorId);
      if (!actor) continue;
      if (actor.role === 'EMPLOYEE' && actor.id !== employeeId) continue;
      if (actor.role === 'DIRECT_MANAGER') {
        const emp = state.users.find((u) => u.id === employeeId);
        if (emp && emp.id !== actor.id && emp.managerId !== actor.id) continue;
      }
    }
    client.ws.send(msg);
  }
}

// REST API (/v1/*)
app.get('/v1/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'fieldmission-api',
    telemetryRunning,
    weatherCacheCells: getWeatherCacheSize(),
    wsClients: managerClients.size,
    serverTimeUtc: new Date().toISOString(),
  });
});

app.get('/v1/sites', (_req: Request, res: Response) => {
  res.json({ sites: CAIRO_SITES });
});

// --- Public Authentication Endpoints ---
app.get('/v1/auth/status', (_req: Request, res: Response) => {
  const admin = getPrimaryAdmin();
  res.json({
    needsAdminSetup: needsAdminSetup(),
    adminUsernameHint: admin?.username ?? 'tarek.admin',
    envAdminPasswordActive: getEffectiveEnvAdminPassword().length > 0,
  });
});

app.get('/v1/auth/managers', (_req: Request, res: Response) => {
  const managers = state.users
    .filter((u) => u.status === 'ACTIVE' && (u.role === 'DIRECT_MANAGER' || u.role === 'SUPER_ADMIN'))
    .map((u) => ({
      id: u.id,
      fullNameAr: u.fullNameAr,
      fullNameEn: u.fullNameEn,
      role: u.role,
    }));
  res.json({ managers });
});

app.post('/v1/auth/bootstrap-admin', (req: Request, res: Response) => {
  if (!needsAdminSetup()) {
    res.status(409).json({
      error: 'Initial admin account has already been configured.',
    });
    return;
  }
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password ?? '');
  if (!isValidUsername(username)) {
    res.status(400).json({
      error: 'Username must be 3–40 characters (letters, numbers, dot, dash, or underscore).',
    });
    return;
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  const admin = getPrimaryAdmin();
  if (!admin) {
    res.status(500).json({ error: 'No SUPER_ADMIN record available.' });
    return;
  }
  if (state.users.some((u) => u.id !== admin.id && u.username.toLowerCase() === username)) {
    res.status(409).json({ error: 'Username is already taken by another user.' });
    return;
  }
  admin.username = username;
  state.credentials[admin.id] = hashPassword(password);
  admin.lastSeenAt = new Date().toISOString();

  appendAudit(
    admin,
    'ADMIN_ACCOUNT_INITIALIZED',
    'users',
    admin.employeeCode,
    `تفعيل بيانات دخول المشرف العام (${admin.username}).`,
    `Initialized SUPER_ADMIN login credentials for @${admin.username}.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);

  const session = createSession(admin.id);
  res.status(201).json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: sanitizeUser(admin),
  });
});

app.post('/v1/auth/login', (req: Request, res: Response) => {
  const ip = req.ip ?? 'unknown';
  const rawIdentifier = normalizeUsername(req.body?.username ?? req.body?.identifier);
  const password = String(req.body?.password ?? '');
  const isAr = req.header('accept-language')?.toLowerCase().startsWith('ar');

  if (!checkRateLimit(`login:${ip}:${rawIdentifier}`, 12, 5 * 60_000)) {
    res.status(429).json({
      error: isAr
        ? 'محاولات تسجيل دخول كثيرة. يرجى المحاولة بعد عدة دقائق.'
        : 'Too many login attempts. Please wait a few minutes and try again.',
    });
    return;
  }

  if (!rawIdentifier || !password) {
    res.status(400).json({
      error: isAr ? 'يرجى إدخال اسم المستخدم وكلمة المرور.' : 'Username and password are required.',
    });
    return;
  }

  if (needsAdminSetup()) {
    res.status(403).json({
      code: 'ADMIN_SETUP_REQUIRED',
      error: isAr
        ? 'لم يتم إعداد كلمة مرور المشرف العام بعد. يرجى إكمال شاشة الإعداد الأولى لتحديد اسم المستخدم وكلمة المرور.'
        : 'Initial Super Admin password has not been set yet. Please complete the first-run setup screen first.',
    });
    return;
  }

  const user = state.users.find(
    (u) =>
      (u.username ?? '').toLowerCase() === rawIdentifier ||
      (u.email ?? '').toLowerCase() === rawIdentifier
  );

  if (!user || !verifyUserPassword(user, password)) {
    res.status(401).json({
      error: isAr ? 'اسم المستخدم أو كلمة المرور غير صحيحة.' : 'Invalid username or password.',
    });
    return;
  }

  if (user.status === 'PENDING_APPROVAL' || user.status === 'PENDING_OTP') {
    res.status(403).json({
      code: 'PENDING_APPROVAL',
      error: isAr
        ? 'حسابك قيد المراجعة وبانتظار اعتماد المدير المباشر أو المشرف العام.'
        : 'Your account is pending approval by your Direct Manager or Super Admin.',
    });
    return;
  }

  if (user.status !== 'ACTIVE') {
    res.status(403).json({
      code: user.status,
      error: isAr
        ? 'تم إيقاف هذا الحساب. يرجى التواصل مع الإدارة.'
        : `Account is currently ${user.status.toLowerCase()}. Please contact administration.`,
    });
    return;
  }

  user.lastSeenAt = new Date().toISOString();
  const session = createSession(user.id);
  appendAudit(
    user,
    'AUTH_LOGIN_SUCCESS',
    'users',
    user.employeeCode,
    `تسجيل دخول المستخدم @${user.username}.`,
    `User @${user.username} signed in.`,
    ip
  );
  saveState(state);

  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: sanitizeUser(user),
  });
});

app.post('/v1/auth/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (token) {
    const tokenHash = sha256Hex(token);
    const session = sessions.get(tokenHash);
    if (session) {
      const user = state.users.find((u) => u.id === session.userId) ?? null;
      sessions.delete(tokenHash);
      if (user) {
        appendAudit(
          user,
          'AUTH_LOGOUT',
          'users',
          user.employeeCode,
          `تسجيل خروج المستخدم @${user.username}.`,
          `User @${user.username} signed out.`,
          req.ip ?? '127.0.0.1'
        );
        saveState(state);
      }
    }
  }
  res.json({ loggedOut: true });
});

app.get('/v1/auth/me', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  res.json({ user: sanitizeUser(ctx.actor) });
});

app.post('/v1/auth/register', (req: Request, res: Response) => {
  const ip = req.ip ?? 'unknown';
  const isAr = req.header('accept-language')?.toLowerCase().startsWith('ar');
  if (!checkRateLimit(`register:${ip}`, 10, 15 * 60_000)) {
    res.status(429).json({
      error: isAr
        ? 'تم تجاوز حد طلبات التسجيل. يرجى المحاولة لاحقًا.'
        : 'Too many registration requests. Please try again later.',
    });
    return;
  }

  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password ?? '');
  const fullNameEn = String(req.body?.fullNameEn ?? '').trim();
  const fullNameAr = String(req.body?.fullNameAr ?? fullNameEn).trim();
  const mobileNumber = String(req.body?.mobileNumber ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const employeeCodeRaw = String(req.body?.employeeCode ?? '').trim().toUpperCase();
  const employeeCode = employeeCodeRaw || `EMP-${Math.floor(2000 + Math.random() * 7900)}`;
  const workerCategory = (req.body?.workerCategory as WorkerCategoryCode) ?? 'WHITE_COLLAR';
  const managerIdInput = req.body?.managerId ? String(req.body.managerId) : '';
  const preferredLocale = req.body?.preferredLocale === 'ar' ? 'ar' : 'en';

  if (!fullNameEn && !fullNameAr) {
    res.status(400).json({ error: isAr ? 'الاسم الكامل مطلوب.' : 'Full name is required.' });
    return;
  }
  if (!isValidUsername(username)) {
    res.status(400).json({
      error: isAr
        ? 'اسم المستخدم يجب أن يكون بين 3 و40 حرفًا (أحرف إنجليزية وأرقام و. - _ فقط).'
        : 'Username must be 3–40 chars using lowercase letters, numbers, dot, dash, or underscore.',
    });
    return;
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    res.status(400).json({ error: isAr ? 'كلمة المرور يجب ألا تقل عن 8 أحرف.' : pwErr });
    return;
  }
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobileNumber)) {
    res.status(400).json({
      error: isAr
        ? 'رقم الجوال يجب أن يكون بالصيغة الدولية (مثال: +201012345678).'
        : 'Mobile number must be valid E.164 format (e.g. +201012345678).',
    });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({
      error: isAr ? 'يرجى إدخال بريد إلكتروني صحيح.' : 'A valid email address is required.',
    });
    return;
  }
  if (state.users.some((u) => u.username.toLowerCase() === username)) {
    res.status(409).json({ error: isAr ? 'اسم المستخدم مستخدم بالفعل.' : 'Username is already taken.' });
    return;
  }
  if (state.users.some((u) => u.email.toLowerCase() === email)) {
    res.status(409).json({ error: isAr ? 'البريد الإلكتروني مسجل بالفعل.' : 'Email is already registered.' });
    return;
  }
  if (state.users.some((u) => u.mobileNumber === mobileNumber)) {
    res.status(409).json({ error: isAr ? 'رقم الجوال مسجل بالفعل.' : 'Mobile number is already registered.' });
    return;
  }
  if (state.users.some((u) => u.employeeCode.toUpperCase() === employeeCode)) {
    res.status(409).json({ error: isAr ? 'كود الموظف مسجل بالفعل.' : 'Employee code already exists.' });
    return;
  }

  const validManager = state.users.find(
    (u) =>
      u.id === managerIdInput &&
      u.status === 'ACTIVE' &&
      (u.role === 'DIRECT_MANAGER' || u.role === 'SUPER_ADMIN')
  );
  const fallbackManager = state.users.find((u) => u.role === 'DIRECT_MANAGER' && u.status === 'ACTIVE');
  const assignedManagerId = validManager?.id ?? fallbackManager?.id ?? getPrimaryAdmin()?.id ?? null;

  const validCategory = state.categories.some((c) => c.code === workerCategory)
    ? workerCategory
    : 'WHITE_COLLAR';

  const nowIso = new Date().toISOString();
  const newUser: UserRecord = {
    id: `u-${crypto.randomUUID().slice(0, 8)}`,
    username,
    employeeCode,
    fullNameAr: fullNameAr || fullNameEn,
    fullNameEn: fullNameEn || fullNameAr,
    mobileNumber,
    email,
    role: 'EMPLOYEE', // Self-registration always starts as EMPLOYEE
    workerCategory: validCategory,
    departmentCode: 'FIELD_OPS',
    departmentNameAr: 'العمليات الميدانية',
    departmentNameEn: 'Field Operations',
    managerId: assignedManagerId,
    preferredLocale,
    status: 'PENDING_APPROVAL', // Access requires Direct Manager or Super Admin approval
    biometricEnrolled: false,
    strongBoxBacked: false,
    deviceId: `dev-${crypto.randomUUID().slice(0, 6)}`,
    deviceModel: 'Web Browser / Pending Device',
    deviceRevokedAt: null,
    lastSeenAt: nowIso,
    customPermissions: [],
  };

  state.users.unshift(newUser);
  state.credentials[newUser.id] = hashPassword(password);

  if (assignedManagerId) {
    pushNotification(
      assignedManagerId,
      'ACCOUNT_PENDING_APPROVAL',
      'طلب تسجيل موظف جديد بانتظار الاعتماد',
      'New Employee Registration Awaiting Approval',
      `قام ${newUser.fullNameAr} (@${newUser.username}) بالتسجيل وبانتظار تفعيل الحساب.`,
      `${newUser.fullNameEn} (@${newUser.username}) registered and is awaiting access approval.`
    );
  }
  const primaryAdmin = getPrimaryAdmin();
  if (primaryAdmin && primaryAdmin.id !== assignedManagerId) {
    pushNotification(
      primaryAdmin.id,
      'ACCOUNT_PENDING_APPROVAL',
      'طلب تسجيل موظف جديد بانتظار الاعتماد',
      'New Employee Registration Awaiting Approval',
      `قام ${newUser.fullNameAr} (@${newUser.username}) بالتسجيل وبانتظار تفعيل الحساب.`,
      `${newUser.fullNameEn} (@${newUser.username}) registered and is awaiting access approval.`
    );
  }

  appendAudit(
    null,
    'USER_SELF_REGISTERED',
    'users',
    newUser.employeeCode,
    `تسجيل ذاتي للموظف ${newUser.fullNameAr} (@${newUser.username}) بحالة PENDING_APPROVAL.`,
    `Employee self-registered: ${newUser.fullNameEn} (@${newUser.username}) awaiting approval.`,
    ip
  );
  if (!saveState(state)) {
    state.users = state.users.filter((u) => u.id !== newUser.id);
    delete state.credentials[newUser.id];
    res.status(500).json({
      error: isAr
        ? 'تعذر حفظ طلب التسجيل في الخادم. يرجى المحاولة مرة أخرى.'
        : 'Failed to persist registration to server storage.',
    });
    return;
  }

  res.status(201).json({
    status: 'PENDING_APPROVAL',
    username: newUser.username,
    message: isAr
      ? 'تم إرسال طلب التسجيل بنجاح. يمكنك تسجيل الدخول بعد اعتماد المدير المباشر أو المشرف العام.'
      : 'Registration submitted. You can sign in once your Direct Manager or Super Admin approves your account.',
  });
});

app.post('/v1/auth/forgot-password', (req: Request, res: Response) => {
  const ip = req.ip ?? 'unknown';
  const isAr = req.header('accept-language')?.toLowerCase().startsWith('ar');
  const identifier = normalizeUsername(
    req.body?.identifier ?? req.body?.username ?? req.body?.email
  );

  if (!checkRateLimit(`forgot:${ip}`, 8, 15 * 60_000)) {
    res.status(429).json({
      error: isAr
        ? 'تم إرسال طلبات كثيرة. يرجى المحاولة لاحقًا.'
        : 'Too many reset requests. Please try again later.',
    });
    return;
  }

  if (!identifier) {
    res.status(400).json({
      error: isAr ? 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني.' : 'Please enter your username or email.',
    });
    return;
  }

  const user = state.users.find(
    (u) => u.username.toLowerCase() === identifier || u.email.toLowerCase() === identifier
  );

  // Always return generic response to prevent account enumeration
  if (user) {
    const rawToken = generateOpaqueToken(24);
    const tokenHash = sha256Hex(rawToken);
    resetTokens.set(tokenHash, {
      tokenHash,
      userId: user.id,
      createdAt: new Date().toISOString(),
      expiresAtMs: Date.now() + RESET_TOKEN_TTL_MS,
      used: false,
    });
    state.passwordResetRequests[user.id] = new Date().toISOString();

    const admin = getPrimaryAdmin();
    if (admin) {
      pushNotification(
        admin.id,
        'PASSWORD_RESET_REQUESTED',
        'طلب إعادة تعيين كلمة مرور',
        'Password Reset Requested',
        `طلب المستخدم ${user.fullNameAr} (@${user.username}) إعادة تعيين كلمة المرور.`,
        `${user.fullNameEn} (@${user.username}) requested a password reset. Update it in Administration → Users.`
      );
    }
    if (user.managerId && user.managerId !== admin?.id) {
      pushNotification(
        user.managerId,
        'PASSWORD_RESET_REQUESTED',
        'طلب إعادة تعيين كلمة مرور',
        'Password Reset Requested',
        `طلب الموظف ${user.fullNameAr} (@${user.username}) إعادة تعيين كلمة المرور.`,
        `${user.fullNameEn} (@${user.username}) requested a password reset.`
      );
    }

    appendAudit(
      null,
      'PASSWORD_RESET_REQUESTED',
      'users',
      user.employeeCode,
      `طلب إعادة تعيين كلمة المرور لـ @${user.username}.`,
      `Password reset requested for @${user.username}.`,
      ip
    );
    saveState(state);

    // Log token strictly to server console for development/out-of-band delivery (never in HTTP response)
    console.info(`[FieldMission Auth] Password reset token issued for @${user.username} (valid 15m): ${rawToken}`);
  }

  res.json({
    requested: true,
    message: isAr
      ? 'إذا كان الحساب مسجلًا لدينا، فقد تم إرسال طلب إعادة تعيين كلمة المرور وإشعار المشرف العام / المدير المباشر. يمكنك استخدام رمز إعادة التعيين أو انتظار تحديث كلمة المرور من الإدارة.'
      : 'If an account matches that username or email, a password reset request has been logged and your administrator/manager has been notified. Use your reset token or contact Administration.',
  });
});

app.post('/v1/auth/reset-password', (req: Request, res: Response) => {
  const isAr = req.header('accept-language')?.toLowerCase().startsWith('ar');
  const rawToken = String(req.body?.token ?? '').trim();
  const newPassword = String(req.body?.newPassword ?? '');

  if (!rawToken) {
    res.status(400).json({ error: isAr ? 'رمز إعادة التعيين مطلوب.' : 'Reset token is required.' });
    return;
  }
  const pwErr = validatePasswordStrength(newPassword);
  if (pwErr) {
    res.status(400).json({ error: isAr ? 'كلمة المرور يجب ألا تقل عن 8 أحرف.' : pwErr });
    return;
  }

  const tokenHash = sha256Hex(rawToken);
  const record = resetTokens.get(tokenHash);
  if (!record || record.used || Date.now() > record.expiresAtMs) {
    res.status(400).json({
      error: isAr
        ? 'رمز إعادة التعيين غير صالح أو منتهي الصلاحية.'
        : 'Reset token is invalid or has expired.',
    });
    return;
  }

  const user = state.users.find((u) => u.id === record.userId);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  record.used = true;
  resetTokens.delete(tokenHash);
  state.credentials[user.id] = hashPassword(newPassword);
  delete state.passwordResetRequests[user.id];
  revokeUserSessions(user.id);

  appendAudit(
    user,
    'PASSWORD_RESET_COMPLETED',
    'users',
    user.employeeCode,
    `تمت إعادة تعيين كلمة المرور للمستخدم @${user.username}.`,
    `Password reset completed for @${user.username}; previous sessions revoked.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);

  res.json({
    reset: true,
    message: isAr
      ? 'تم تحديث كلمة المرور بنجاح. يمكنك الآن تسجيل الدخول.'
      : 'Password updated successfully. You can now sign in.',
  });
});

app.get('/v1/bootstrap', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const payload: BootstrapPayload = {
    actor: sanitizeUser(actor),
    categories: state.categories,
    branches: CAIRO_SITES.map((s, idx) => ({
      id: s.id,
      code: `BR-0${idx + 1}`,
      nameAr: s.labelAr,
      nameEn: s.labelEn,
      addressAr: s.labelAr,
      addressEn: s.labelEn,
      lat: s.lat,
      lng: s.lng,
      geofenceRadiusM: s.geofenceM,
      isActive: true,
    })),
    departments: DEFAULT_DEPARTMENTS,
    jobTitles: DEFAULT_JOB_TITLES,
    shiftSchedules: [],
    users: scopeUsers(actor).map(sanitizeUser),
    roles: state.roles,
    permissions: state.permissions,
    missions: scopeMissions(actor),
    attendance: scopeAttendance(actor),
    livePositions: scopeLivePositions(actor),
    notifications:
      actor.role === 'SUPER_ADMIN'
        ? state.notifications
        : state.notifications.filter((n) => n.recipientId === actor.id || actor.role === 'DIRECT_MANAGER'),
    auditLogs: actor.role === 'SUPER_ADMIN' ? state.auditLogs : [],
    weatherCacheCount: getWeatherCacheSize(),
    registrationEnabled: true,
    serverTimeUtc: new Date().toISOString(),
  };
  res.json(payload);
});

app.patch('/v1/users/me/locale', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const preferredLocale = req.body?.preferredLocale === 'ar' ? 'ar' : 'en';
  actor.preferredLocale = preferredLocale;
  actor.lastSeenAt = new Date().toISOString();
  saveState(state);
  res.json({ preferredLocale, updatedAt: actor.lastSeenAt });
});

app.get('/v1/worker-categories', (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  res.json({ categories: state.categories });
});

app.patch('/v1/worker-categories/:code', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  if (actor.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Only SUPER_ADMIN can edit worker category policies.' });
    return;
  }
  const code = String(req.params.code) as WorkerCategoryCode;
  const cat = state.categories.find((c) => c.code === code);
  if (!cat) {
    res.status(404).json({ error: 'Worker category not found.' });
    return;
  }
  const {
    movingPingIntervalSec,
    stationaryPingIntervalSec,
    requireGeofenceCheckin,
    requirePhotoProof,
    requireWeatherSnapshot,
    defaultGeofenceM,
  } = req.body ?? {};

  if (typeof movingPingIntervalSec === 'number') {
    cat.movingPingIntervalSec = Math.max(5, Math.min(300, Math.round(movingPingIntervalSec)));
  }
  if (typeof stationaryPingIntervalSec === 'number') {
    cat.stationaryPingIntervalSec = Math.max(30, Math.min(900, Math.round(stationaryPingIntervalSec)));
  }
  if (typeof defaultGeofenceM === 'number') {
    cat.defaultGeofenceM = Math.max(25, Math.min(5000, Math.round(defaultGeofenceM)));
  }
  if (typeof requireGeofenceCheckin === 'boolean') cat.requireGeofenceCheckin = requireGeofenceCheckin;
  if (typeof requirePhotoProof === 'boolean') cat.requirePhotoProof = requirePhotoProof;
  if (typeof requireWeatherSnapshot === 'boolean') cat.requireWeatherSnapshot = requireWeatherSnapshot;

  appendAudit(
    actor,
    'CATEGORY_POLICY_UPDATED',
    'worker_categories',
    cat.code,
    `تعديل سياسة فئة ${cat.nameAr}: نبض ${cat.movingPingIntervalSec}ث / نطاق ${cat.defaultGeofenceM}م.`,
    `Updated ${cat.nameEn} policy: ${cat.movingPingIntervalSec}s ping / ${cat.defaultGeofenceM}m geofence.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ category: cat });
});

app.post('/v1/users/:userId/approve', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  if (actor.role === 'EMPLOYEE') {
    res.status(403).json({ error: 'Insufficient permissions to approve accounts.' });
    return;
  }
  const target = state.users.find((u) => u.id === req.params.userId);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (actor.role === 'DIRECT_MANAGER' && !isManagerOf(actor, target) && target.managerId !== null) {
    res.status(403).json({ error: 'Cross-team approval denied (scoped to direct reports).' });
    return;
  }
  const requestedRole = (req.body?.role as RoleCode) ?? 'EMPLOYEE';
  if (actor.role !== 'SUPER_ADMIN' && requestedRole !== 'EMPLOYEE') {
    res.status(403).json({ error: 'Role escalation forbidden for DIRECT_MANAGER.' });
    return;
  }
  const requestedCategory = (req.body?.workerCategory as WorkerCategoryCode) ?? target.workerCategory;
  target.status = 'ACTIVE';
  target.role = requestedRole;
  target.workerCategory = requestedCategory;
  target.managerId = req.body?.managerId ?? target.managerId ?? 'u-mgr-1';
  target.lastSeenAt = new Date().toISOString();

  appendAudit(
    actor,
    'USER_APPROVED',
    'users',
    target.employeeCode,
    `اعتماد حساب ${target.fullNameAr} بدور ${target.role} وفئة ${target.workerCategory}.`,
    `Approved ${target.fullNameEn} as ${target.role} (${target.workerCategory}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({
    userId: target.id,
    status: target.status,
    role: target.role,
    workerCategory: target.workerCategory,
    approvedAt: target.lastSeenAt,
  });
});

app.post('/v1/users/:userId/reject', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  if (actor.role === 'EMPLOYEE') {
    res.status(403).json({ error: 'Insufficient permissions to reject accounts.' });
    return;
  }
  const target = state.users.find((u) => u.id === req.params.userId);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (actor.role === 'DIRECT_MANAGER' && !isManagerOf(actor, target)) {
    res.status(403).json({ error: 'Cross-team rejection denied (scoped to direct reports).' });
    return;
  }
  if (target.status !== 'PENDING_APPROVAL' && target.status !== 'PENDING_OTP') {
    res.status(409).json({ error: 'Only pending registrations can be rejected.' });
    return;
  }
  target.status = 'ARCHIVED';
  target.lastSeenAt = new Date().toISOString();
  revokeUserSessions(target.id);

  appendAudit(
    actor,
    'USER_REJECTED',
    'users',
    target.employeeCode,
    `رفض طلب تسجيل ${target.fullNameAr} (@${target.username}).`,
    `Rejected registration for ${target.fullNameEn} (@${target.username}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ userId: target.id, status: target.status });
});

app.delete('/v1/devices/:deviceId', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const target = state.users.find((u) => u.deviceId === req.params.deviceId);
  if (!target) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  if (actor.role === 'EMPLOYEE' && target.id !== actor.id) {
    res.status(403).json({ error: 'Employees can only revoke their own device.' });
    return;
  }
  if (actor.role === 'DIRECT_MANAGER' && target.id !== actor.id && target.managerId !== actor.id) {
    res.status(403).json({ error: 'Device out of manager scope.' });
    return;
  }
  target.deviceRevokedAt = new Date().toISOString();
  target.biometricEnrolled = false;
  target.strongBoxBacked = false;

  appendAudit(
    actor,
    'DEVICE_REVOKED',
    'user_devices',
    String(req.params.deviceId),
    `إلغاء اعتماد الجهاز ${target.deviceModel} ومفتاح البصمة للموظف ${target.fullNameAr}.`,
    `Revoked device ${target.deviceModel} and biometric public key for ${target.fullNameEn}.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ deviceId: req.params.deviceId, revoked: true, revokedAt: target.deviceRevokedAt });
});

app.get('/v1/weather/live', async (req: Request, res: Response) => {
  const lat = Number(req.query.lat ?? 30.0444);
  const lng = Number(req.query.lng ?? 31.2357);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    res.status(400).json({ error: 'Valid lat and lng query parameters are required.' });
    return;
  }
  const snapshot = await fetchWeatherSnapshot(lat, lng);
  res.json({ weather: snapshot, cacheCells: getWeatherCacheSize() });
});

// Zero-IAM Firebase ID token verification against Google's public x509 certs (cached)
let cachedFirebaseProjectId: string | null = null;
function getFirebaseProjectId(): string | null {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      cachedFirebaseProjectId = parsed.projectId.trim();
      return cachedFirebaseProjectId;
    }
  } catch {
    // Config missing
  }
  return null;
}

let cachedGoogleCerts: { expiresAt: number; certs: Record<string, string> } | null = null;
async function getGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  if (cachedGoogleCerts && cachedGoogleCerts.expiresAt > Date.now()) {
    return cachedGoogleCerts.certs;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Unable to fetch Firebase public certificates.');
  }
  const cacheControl = resp.headers.get('cache-control') ?? '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 300;
  const certs = (await resp.json()) as Record<string, string>;
  cachedGoogleCerts = { expiresAt: Date.now() + ttlSec * 1000, certs };
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

async function verifyFirebaseIdToken(token: string): Promise<{ uid: string; email?: string } | null> {
  const projectId = getFirebaseProjectId();
  if (!projectId) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) return null;
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (!payload.iat || payload.iat > nowSec + 300) return null;

    const certs = await getGoogleSecureTokenCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const valid = verifier.verify(cert, decodeBase64Url(parts[2]));
    if (!valid) return null;
    return { uid: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}

// Server-side check-in verification: ZERO Firestore reads/writes!
// Returns authoritative UTC timestamp, cached Open-Meteo weather, clock skew, and anomaly flags.
app.post('/v1/attendance/verify', async (req: Request, res: Response) => {
  const authHeader = String(req.headers.authorization ?? '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer) {
    res.status(401).json({ error: 'Authentication token required.' });
    return;
  }
  const verifiedUser = await verifyFirebaseIdToken(bearer);
  if (!verifiedUser) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
    return;
  }

  const body = (req.body ?? {}) as {
    lat?: unknown;
    lng?: unknown;
    accuracyM?: unknown;
    capturedAtClient?: unknown;
    previousLat?: unknown;
    previousLng?: unknown;
    previousRecordedAt?: unknown;
    isMockLocation?: unknown;
  };

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const accuracyM = Number(body.accuracyM ?? 20);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(accuracyM)) {
    res.status(400).json({ error: 'Valid lat, lng, and accuracyM are required.' });
    return;
  }
  if (!isInsideEgypt(lat, lng)) {
    res.status(400).json({ error: 'Check-in coordinates must be inside Egypt.' });
    return;
  }

  const nowMs = Date.now();
  const serverRecordedAt = new Date(nowMs).toISOString();

  let clockSkewSec: number | null = null;
  const anomalyFlags: string[] = [];

  if (typeof body.capturedAtClient === 'string') {
    const clientMs = Date.parse(body.capturedAtClient);
    if (Number.isFinite(clientMs)) {
      clockSkewSec = Math.round((nowMs - clientMs) / 1000);
      if (Math.abs(clockSkewSec) > 120) {
        anomalyFlags.push('CLOCK_SKEW');
      }
    }
  }

  if (accuracyM > 150) {
    anomalyFlags.push('LOW_GPS_ACCURACY');
  }

  if (body.isMockLocation === true) {
    anomalyFlags.push('MOCK_LOCATION');
  }

  const prevLat = Number(body.previousLat);
  const prevLng = Number(body.previousLng);
  const prevTimeMs =
    typeof body.previousRecordedAt === 'string' ? Date.parse(body.previousRecordedAt) : NaN;
  if (
    Number.isFinite(prevLat) &&
    Number.isFinite(prevLng) &&
    Number.isFinite(prevTimeMs) &&
    nowMs > prevTimeMs
  ) {
    const distM = haversineMeters(prevLat, prevLng, lat, lng);
    const hours = (nowMs - prevTimeMs) / 3_600_000;
    if (distM > 2000 && hours > 0 && hours < 24) {
      const speedKmh = distM / 1000 / hours;
      if (speedKmh > 160) {
        anomalyFlags.push('IMPOSSIBLE_TRAVEL');
      }
    }
  }

  let weather;
  try {
    weather = await fetchWeatherSnapshot(lat, lng);
  } catch {
    weather = {
      id: `ws-unavail-${nowMs}`,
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
      fetchedAt: serverRecordedAt,
    };
  }

  if (weather.availability === 'UNAVAILABLE') {
    anomalyFlags.push('WEATHER_UNVERIFIED');
  }

  res.json({
    serverRecordedAt,
    verificationSource: 'SERVER_VERIFIED',
    clockSkewSec,
    anomalyFlags,
    weather,
  });
});

// Server-side Gemini client for concise Arabic -> English mission title translation (ZERO Firestore reads/writes)
let sharedGeminiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = String(process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  if (!sharedGeminiClient) {
    sharedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedGeminiClient;
}

const translationCache = new Map<string, { translated: string; expiresAt: number }>();
const TRANSLATION_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

app.post('/v1/translate', async (req: Request, res: Response) => {
  const authHeader = String(req.headers.authorization ?? '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer) {
    res.status(401).json({ error: 'Authentication token required.' });
    return;
  }
  const verifiedUser = await verifyFirebaseIdToken(bearer);
  if (!verifiedUser) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
    return;
  }

  if (!checkRateLimit(`translate:${verifiedUser.uid}`, 40, 60_000)) {
    res.status(429).json({ error: 'Too many translation requests. Please wait a moment.' });
    return;
  }

  const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const sourceLang = req.body?.sourceLang === 'en' ? 'en' : 'ar';
  const targetLang = req.body?.targetLang === 'ar' ? 'ar' : 'en';

  if (!rawText) {
    res.status(400).json({ error: 'Text to translate is required.' });
    return;
  }
  if (rawText.length > 200) {
    res.status(400).json({ error: 'Text must be 200 characters or fewer.' });
    return;
  }
  if (sourceLang === targetLang) {
    res.json({ translatedText: rawText, cached: true });
    return;
  }

  const cacheKey = `${sourceLang}->${targetLang}:${rawText.toLowerCase()}`;
  const cached = translationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ translatedText: cached.translated, cached: true });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'Translation service is unavailable because GEMINI_API_KEY is not configured.',
    });
    return;
  }

  try {
    const sourceName = sourceLang === 'ar' ? 'Arabic' : 'English';
    const targetName = targetLang === 'ar' ? 'Arabic' : 'English';
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: rawText,
      system_instruction:
        `You are a concise translator for a field operations and missions app. ` +
        `Translate the user's short mission title from ${sourceName} to natural, professional ${targetName}. ` +
        `Output ONLY the translated title with no quotes, explanations, markdown, or extra punctuation.`,
      generation_config: { thinking_level: 'minimal' },
      store: false,
    });

    const translated = String(interaction.output_text ?? '')
      .trim()
      .replace(/^["'«»“”]+|["'«»“”]+$/g, '')
      .trim();

    if (!translated) {
      res.status(502).json({ error: 'Translation returned an empty response.' });
      return;
    }

    if (translationCache.size > 500) {
      const oldestKey = translationCache.keys().next().value;
      if (oldestKey) translationCache.delete(oldestKey);
    }
    translationCache.set(cacheKey, {
      translated,
      expiresAt: Date.now() + TRANSLATION_CACHE_TTL_MS,
    });

    res.json({ translatedText: translated, cached: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Translation request failed.';
    res.status(502).json({ error: msg });
  }
});

// Egypt Geocoding Search & Reverse Lookup (Nominatim + Photon + local fallback)
const geoSearchCache = new Map<string, { expiresAt: number; results: EgyptGeoSearchResult[] }>();
const geoReverseCache = new Map<string, { expiresAt: number; ar: string; en: string }>();

function classifyGeoKind(category?: string, type?: string, osmValue?: string): EgyptGeoPlaceKind {
  const c = `${category ?? ''} ${type ?? ''} ${osmValue ?? ''}`.toLowerCase();
  if (
    c.includes('highway') ||
    c.includes('road') ||
    c.includes('street') ||
    c.includes('residential') ||
    c.includes('primary') ||
    c.includes('secondary') ||
    c.includes('tertiary') ||
    c.includes('pedestrian')
  ) {
    return 'street';
  }
  if (c.includes('city') || c.includes('town')) return 'city';
  if (
    c.includes('suburb') ||
    c.includes('neighbourhood') ||
    c.includes('quarter') ||
    c.includes('district') ||
    c.includes('village') ||
    c.includes('borough')
  ) {
    return 'area';
  }
  return 'place';
}

function hasArabicChars(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function makeBilingualFromSingle(label: string, lat: number, lng: number): { ar: string; en: string } {
  const hub = resolveEgyptPlaceLabel(lat, lng);
  const trimmed = label.trim();
  if (!trimmed) return hub;
  if (hasArabicChars(trimmed)) {
    return { ar: trimmed, en: trimmed };
  }
  return { ar: trimmed, en: trimmed };
}

app.get('/v1/geo/search', async (req: Request, res: Response) => {
  const rawQuery = String(req.query.q ?? '').trim();
  const lang = req.query.lang === 'ar' ? 'ar' : 'en';
  if (rawQuery.length < 2) {
    res.json({ results: [] });
    return;
  }

  const cacheKey = `${lang}:${rawQuery.toLowerCase()}`;
  const cached = geoSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ results: cached.results });
    return;
  }

  const localResults = searchEgyptLocalPlaces(rawQuery, 4);
  const merged: EgyptGeoSearchResult[] = [];

  const addCandidate = (candidate: EgyptGeoSearchResult) => {
    if (!isInsideEgypt(candidate.lat, candidate.lng)) return;
    const duplicate = merged.some(
      (existing) =>
        quickDistanceKm(existing.lat, existing.lng, candidate.lat, candidate.lng) < 0.25 &&
        existing.nameEn.toLowerCase() === candidate.nameEn.toLowerCase()
    );
    if (!duplicate) {
      merged.push(candidate);
    }
  };

  const fetchNominatim = async (): Promise<EgyptGeoSearchResult[]> => {
    try {
      const url = new URL('https://nominatim.openstreetmap.org/search');
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('countrycodes', 'eg');
      url.searchParams.set('accept-language', lang === 'ar' ? 'ar,en' : 'en,ar');
      url.searchParams.set('limit', '8');
      url.searchParams.set('q', rawQuery);

      const resp = await fetch(url.toString(), {
        headers: { 'User-Agent': 'FieldMission-Egypt/1.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) return [];
      const data = (await resp.json()) as Array<{
        place_id: number;
        lat: string;
        lon: string;
        name?: string;
        display_name?: string;
        category?: string;
        type?: string;
        address?: Record<string, string>;
      }>;
      if (!Array.isArray(data)) return [];
      return data
        .map((item): EgyptGeoSearchResult | null => {
          const lat = Number(Number(item.lat).toFixed(5));
          const lng = Number(Number(item.lon).toFixed(5));
          if (!isInsideEgypt(lat, lng)) return null;
          const display = String(item.display_name ?? '').trim();
          const addr = item.address ?? {};
          const primary =
            String(item.name ?? '').trim() ||
            addr.road ||
            addr.suburb ||
            addr.neighbourhood ||
            addr.city ||
            addr.town ||
            display.split(',')[0]?.trim() ||
            'Egypt Location';
          const shortAddressParts = [
            addr.road && addr.road !== primary ? addr.road : '',
            addr.suburb || addr.neighbourhood || addr.city_district || '',
            addr.city || addr.town || addr.state || '',
          ].filter(Boolean);
          const cleanAddress =
            shortAddressParts.length > 0
              ? Array.from(new Set([primary, ...shortAddressParts])).join(lang === 'ar' ? '، ' : ', ')
              : display.split(',').slice(0, 4).join(', ').trim() || primary;
          const biName = makeBilingualFromSingle(primary, lat, lng);
          const biAddr = makeBilingualFromSingle(cleanAddress, lat, lng);
          return {
            id: `osm-${item.place_id}`,
            lat,
            lng,
            nameEn: biName.en,
            nameAr: biName.ar,
            addressEn: biAddr.en,
            addressAr: biAddr.ar,
            kind: classifyGeoKind(item.category, item.type),
            source: 'osm',
          };
        })
        .filter((x): x is EgyptGeoSearchResult => x !== null);
    } catch {
      return [];
    }
  };

  const fetchPhoton = async (): Promise<EgyptGeoSearchResult[]> => {
    try {
      const url = new URL('https://photon.komoot.io/api/');
      url.searchParams.set('q', rawQuery);
      url.searchParams.set('lat', '30.0444');
      url.searchParams.set('lon', '31.2357');
      url.searchParams.set('bbox', '24.7,21.7,37.0,31.8');
      url.searchParams.set('limit', '8');
      if (lang === 'en') {
        url.searchParams.set('lang', 'en');
      }

      const resp = await fetch(url.toString(), {
        headers: { 'User-Agent': 'FieldMission-Egypt/1.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) return [];
      const json = (await resp.json()) as {
        features?: Array<{
          geometry?: { coordinates?: [number, number] };
          properties?: {
            osm_id?: number;
            osm_key?: string;
            osm_value?: string;
            type?: string;
            name?: string;
            street?: string;
            district?: string;
            locality?: string;
            city?: string;
            state?: string;
            countrycode?: string;
          };
        }>;
      };
      if (!Array.isArray(json.features)) return [];
      return json.features
        .map((feat, idx): EgyptGeoSearchResult | null => {
          const coords = feat.geometry?.coordinates;
          if (!coords || coords.length < 2) return null;
          const lng = Number(Number(coords[0]).toFixed(5));
          const lat = Number(Number(coords[1]).toFixed(5));
          if (!isInsideEgypt(lat, lng)) return null;
          const p = feat.properties ?? {};
          if (p.countrycode && p.countrycode.toUpperCase() !== 'EG') return null;

          const primary =
            String(p.name ?? '').trim() ||
            String(p.street ?? '').trim() ||
            String(p.district ?? '').trim() ||
            String(p.city ?? '').trim() ||
            'Egypt Location';
          const parts = [p.street, p.district || p.locality, p.city || p.state].filter(
            (v): v is string => Boolean(v && v.trim())
          );
          const cleanAddress = Array.from(new Set([primary, ...parts])).join(
            lang === 'ar' ? '، ' : ', '
          );
          const biName = makeBilingualFromSingle(primary, lat, lng);
          const biAddr = makeBilingualFromSingle(cleanAddress, lat, lng);
          return {
            id: `photon-${p.osm_id ?? idx}-${lat}`,
            lat,
            lng,
            nameEn: biName.en,
            nameAr: biName.ar,
            addressEn: biAddr.en,
            addressAr: biAddr.ar,
            kind: classifyGeoKind(p.osm_key, p.type, p.osm_value),
            source: 'photon',
          };
        })
        .filter((x): x is EgyptGeoSearchResult => x !== null);
    } catch {
      return [];
    }
  };

  const [osmResults, photonResults] = await Promise.all([fetchNominatim(), fetchPhoton()]);

  for (const r of osmResults) addCandidate(r);
  for (const r of photonResults) addCandidate(r);
  for (const r of localResults) addCandidate(r);

  const finalResults = merged.slice(0, 8);
  if (geoSearchCache.size > 250) {
    geoSearchCache.clear();
  }
  geoSearchCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60_000, results: finalResults });
  res.json({ results: finalResults });
});

app.get('/v1/geo/reverse', async (req: Request, res: Response) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!isInsideEgypt(lat, lng)) {
    res.json({ ar: 'خارج حدود مصر', en: 'Outside Egypt' });
    return;
  }

  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = geoReverseCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ ar: cached.ar, en: cached.en });
    return;
  }

  const fallback = resolveEgyptPlaceLabel(lat, lng);
  try {
    const fetchLang = async (acceptLang: 'ar' | 'en') => {
      const url = new URL('https://nominatim.openstreetmap.org/reverse');
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('lat', String(lat));
      url.searchParams.set('lon', String(lng));
      url.searchParams.set('zoom', '17');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('accept-language', acceptLang);
      const r = await fetch(url.toString(), {
        headers: { 'User-Agent': 'FieldMission-Egypt/1.0' },
        signal: AbortSignal.timeout(3500),
      });
      if (!r.ok) return null;
      const d = (await r.json()) as {
        name?: string;
        display_name?: string;
        address?: Record<string, string>;
      };
      const addr = d.address ?? {};
      const parts = [
        d.name,
        addr.road,
        addr.suburb || addr.neighbourhood || addr.city_district,
        addr.city || addr.town || addr.state,
      ].filter((v): v is string => Boolean(v && v.trim()));
      const label =
        parts.length > 0
          ? Array.from(new Set(parts)).join(acceptLang === 'ar' ? '، ' : ', ')
          : d.display_name?.split(',').slice(0, 3).join(', ').trim() ?? null;
      return label;
    };

    const [arLabel, enLabel] = await Promise.all([fetchLang('ar'), fetchLang('en')]);
    const result = {
      ar: arLabel || fallback.ar,
      en: enLabel || fallback.en,
    };
    if (geoReverseCache.size > 300) geoReverseCache.clear();
    geoReverseCache.set(key, { expiresAt: Date.now() + 30 * 60_000, ...result });
    res.json(result);
  } catch {
    res.json(fallback);
  }
});

app.get('/v1/attendance', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  let items = scopeAttendance(actor);
  const category = req.query.category as string | undefined;
  const syncState = req.query.syncState as string | undefined;
  const severeOnly = req.query.severeOnly === 'true';

  if (category && category !== 'ALL') items = items.filter((a) => a.workerCategory === category);
  if (syncState && syncState !== 'ALL') items = items.filter((a) => a.syncState === syncState);
  if (severeOnly) items = items.filter((a) => a.weather.isSevereAlert);

  res.json({ items, total: items.length });
});

app.post('/v1/attendance/check-in', async (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const idempotencyKey = String(req.header('idempotency-key') ?? req.body?.idempotencyKey ?? crypto.randomUUID());

  const existing = state.attendance.find((a) => a.idempotencyKey === idempotencyKey);
  if (existing) {
    res.status(409).json({
      error: 'Duplicate Idempotency-Key ignored (already recorded).',
      duplicate: true,
      attendance: existing,
    });
    return;
  }

  const targetUserId = String(req.body?.userId ?? actor.id);
  const subject = state.users.find((u) => u.id === targetUserId) ?? actor;
  if (actor.role === 'EMPLOYEE' && subject.id !== actor.id) {
    res.status(403).json({ error: 'Cannot record check-in on behalf of another employee.' });
    return;
  }

  const lat = Number(req.body?.latitude ?? 30.0444);
  const lng = Number(req.body?.longitude ?? 31.2357);
  const accuracyM = Math.max(1, Number(req.body?.accuracyMeters ?? 9.5));
  const missionId = req.body?.missionId ? String(req.body.missionId) : null;
  const isMockLocation = Boolean(req.body?.isMockLocation);
  const isOfflineReplay = Boolean(req.body?.offlineQueued);
  const severeDemo = (req.body?.simulateSevereWeather as 'heat' | 'wind' | 'rain' | null) ?? null;

  // Enforce Egypt-only country boundary — no specific site/radius out-of-range restriction
  if (!isInsideEgypt(lat, lng)) {
    res.status(422).json({
      error:
        req.header('accept-language')?.toLowerCase().startsWith('ar')
          ? 'يجب أن يكون تسجيل الحضور داخل حدود جمهورية مصر العربية فقط.'
          : 'Check-in is only allowed within Egypt.',
    });
    return;
  }

  const placeLabel = resolveEgyptPlaceLabel(lat, lng);

  // Anti-Spoofing: client-supplied weather values are intentionally ignored
  const weather = await fetchWeatherSnapshot(lat, lng, { bypassSevereDemo: severeDemo });
  if (isOfflineReplay) {
    weather.availability = 'WEATHER_PENDING';
  }

  const syncState = isMockLocation ? 'FLAGGED' : isOfflineReplay ? 'OFFLINE_QUEUED' : 'SYNCED';
  const serverNow = new Date().toISOString();

  const event: AttendanceEvent = {
    id: crypto.randomUUID(),
    idempotencyKey,
    userId: subject.id,
    workerCategory: subject.workerCategory,
    missionId,
    eventType: 'CHECK_IN',
    lat,
    lng,
    accuracyM,
    addressLabelAr: placeLabel.ar,
    addressLabelEn: placeLabel.en,
    distanceFromTargetM: null,
    withinGeofence: true,
    weather,
    capturedAtClient: String(req.body?.capturedAtClient ?? serverNow),
    recordedAtServer: serverNow,
    timezone: String(req.body?.timezone ?? 'Africa/Cairo'),
    isMockLocation,
    syncState,
    photoProofName: req.body?.photoProofName ? String(req.body.photoProofName) : null,
    notes: String(req.body?.notes ?? ''),
  };

  state.attendance.unshift(event);

  // Update live marker snapshot
  const live = state.livePositions.find((p) => p.employeeId === subject.id);
  if (live) {
    live.lat = lat;
    live.lng = lng;
    live.lastWeatherTempC = weather.temperatureC;
    live.lastWeatherConditionAr = weather.conditionAr;
    live.lastWeatherConditionEn = weather.conditionEn;
    live.isSevereWeather = weather.isSevereAlert;
    live.isMockLocation = isMockLocation;
    live.withinGeofence = true;
    live.distanceFromTargetM = null;
    live.recordedAt = serverNow;
    broadcastToManagers({ type: 'LOCATION_UPDATE', payload: live }, subject.id);
  }

  if (weather.isSevereAlert) {
    pushNotification(
      subject.managerId ?? 'u-admin-1',
      'WEATHER_ALERT_CHECKIN',
      'تنبيه طقس قاسٍ عند تسجيل الحضور',
      'Severe Weather Alert on Check-In',
      `سجّل ${subject.fullNameAr} حضورًا في ظروف (${weather.conditionAr} — ${weather.temperatureC}°م / رياح ${weather.windSpeedKmh} كم/س).`,
      `${subject.fullNameEn} checked in during ${weather.conditionEn} (${weather.temperatureC}°C / ${weather.windSpeedKmh} km/h wind).`
    );
  }

  if (isMockLocation) {
    pushNotification(
      subject.managerId ?? 'u-admin-1',
      'ANTI_MOCK_FLAGGED',
      'تم وسم محاولة حضور بموقع وهمي',
      'Flagged Mock Location Check-In',
      `تم اكتشاف مزود موقع وهمي في حضور ${subject.fullNameAr}.`,
      `Mock GPS location signal flagged for ${subject.fullNameEn}.`
    );
    appendAudit(
      subject,
      'ATTENDANCE_MOCK_FLAGGED',
      'attendance_events',
      event.id,
      `محاولة تسجيل حضور بموقع وهمي (${lat.toFixed(4)}, ${lng.toFixed(4)}).`,
      `Flagged mock location check-in at (${lat.toFixed(4)}, ${lng.toFixed(4)}).`,
      req.ip ?? '127.0.0.1'
    );
  }

  saveState(state);
  broadcastToManagers({ type: 'ATTENDANCE_EVENT', payload: event }, subject.id);
  res.status(201).json({ attendance: event });
});

app.post('/v1/attendance/check-out', async (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const idempotencyKey = String(req.header('idempotency-key') ?? req.body?.idempotencyKey ?? crypto.randomUUID());
  const existing = state.attendance.find((a) => a.idempotencyKey === idempotencyKey);
  if (existing) {
    res.status(409).json({ error: 'Duplicate Idempotency-Key.', duplicate: true, attendance: existing });
    return;
  }

  const checkInId = String(req.body?.checkInAttendanceId ?? '');
  const openCheckIn = state.attendance.find((a) => a.id === checkInId && a.eventType === 'CHECK_IN');
  const subject = openCheckIn
    ? state.users.find((u) => u.id === openCheckIn.userId) ?? actor
    : actor;

  const lat = Number(req.body?.latitude ?? openCheckIn?.lat ?? 30.0444);
  const lng = Number(req.body?.longitude ?? openCheckIn?.lng ?? 31.2357);

  if (!isInsideEgypt(lat, lng)) {
    res.status(422).json({
      error:
        req.header('accept-language')?.toLowerCase().startsWith('ar')
          ? 'يجب أن يكون تسجيل الانصراف داخل حدود جمهورية مصر العربية فقط.'
          : 'Check-out is only allowed within Egypt.',
    });
    return;
  }

  const placeLabel = resolveEgyptPlaceLabel(lat, lng);
  const weather = await fetchWeatherSnapshot(lat, lng);
  const serverNow = new Date().toISOString();
  const durationMin = openCheckIn
    ? Math.max(1, Math.round((Date.now() - new Date(openCheckIn.recordedAtServer).getTime()) / 60000))
    : 480;

  const event: AttendanceEvent = {
    id: crypto.randomUUID(),
    idempotencyKey,
    userId: subject.id,
    workerCategory: subject.workerCategory,
    missionId: openCheckIn?.missionId ?? null,
    eventType: 'CHECK_OUT',
    lat,
    lng,
    accuracyM: Math.max(1, Number(req.body?.accuracyMeters ?? 11.2)),
    addressLabelAr: placeLabel.ar,
    addressLabelEn: placeLabel.en,
    distanceFromTargetM: null,
    withinGeofence: true,
    weather,
    capturedAtClient: String(req.body?.capturedAtClient ?? serverNow),
    recordedAtServer: serverNow,
    timezone: 'Africa/Cairo',
    isMockLocation: Boolean(req.body?.isMockLocation),
    syncState: Boolean(req.body?.isMockLocation) ? 'FLAGGED' : 'SYNCED',
    photoProofName: req.body?.photoProofName ? String(req.body.photoProofName) : null,
    notes: String(req.body?.notes ?? ''),
    shiftDurationMinutes: durationMin,
  };

  state.attendance.unshift(event);
  saveState(state);
  broadcastToManagers({ type: 'ATTENDANCE_EVENT', payload: event }, subject.id);
  res.status(201).json({ attendance: event });
});

app.post('/v1/missions', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const employeeId = String(req.body?.employeeId ?? actor.id);
  const employee = state.users.find((u) => u.id === employeeId);
  if (!employee) {
    res.status(404).json({ error: 'Target employee not found.' });
    return;
  }
  if (actor.role === 'EMPLOYEE' && employee.id !== actor.id) {
    res.status(403).json({ error: 'Employees can only create missions for themselves.' });
    return;
  }
  if (actor.role === 'DIRECT_MANAGER' && employee.managerId !== actor.id && employee.id !== actor.id) {
    res.status(403).json({ error: 'Target employee is outside manager scope.' });
    return;
  }

  const refCode = `MSN-2026-${String(state.nextMissionSeq++).padStart(4, '0')}`;
  const initialStatus: MissionStatus = actor.role === 'EMPLOYEE' ? 'PENDING_APPROVAL' : 'APPROVED';
  const nowIso = new Date().toISOString();

  const mission: MissionRecord = {
    id: crypto.randomUUID(),
    referenceCode: refCode,
    titleAr: String(req.body?.titleAr ?? req.body?.titleEn ?? 'مهمة ميدانية جديدة'),
    titleEn: String(req.body?.titleEn ?? req.body?.titleAr ?? 'New Field Mission'),
    descriptionAr: String(req.body?.descriptionAr ?? req.body?.descriptionEn ?? ''),
    descriptionEn: String(req.body?.descriptionEn ?? req.body?.descriptionAr ?? ''),
    employeeId: employee.id,
    managerId: employee.managerId ?? 'u-mgr-1',
    createdBy: actor.id,
    destinationLat: Number(req.body?.destinationLat ?? 30.0444),
    destinationLng: Number(req.body?.destinationLng ?? 31.2357),
    destinationAddressAr: String(req.body?.destinationAddressAr ?? 'القاهرة الكبرى'),
    destinationAddressEn: String(req.body?.destinationAddressEn ?? 'Greater Cairo'),
    geofenceRadiusM: Math.max(25, Math.min(5000, Number(req.body?.geofenceRadiusM ?? 150))),
    priority: (req.body?.priority as MissionPriority) ?? 'NORMAL',
    status: initialStatus,
    scheduledStartAt: String(req.body?.scheduledStartAt ?? nowIso),
    scheduledEndAt: String(req.body?.scheduledEndAt ?? new Date(Date.now() + 4 * 3600_000).toISOString()),
    startedAt: null,
    completedAt: null,
    history: [
      {
        fromStatus: null,
        toStatus: initialStatus,
        changedBy: actor.id,
        reason: actor.role === 'EMPLOYEE' ? 'Submitted for manager approval' : 'Created & approved',
        createdAt: nowIso,
      },
    ],
  };

  state.missions.unshift(mission);
  appendAudit(
    actor,
    'MISSION_CREATED',
    'missions',
    mission.referenceCode,
    `إنشاء المهمة ${mission.titleAr} (${mission.status}).`,
    `Created mission ${mission.titleEn} (${mission.status}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  broadcastToManagers({ type: 'MISSION_UPDATED', payload: mission }, mission.employeeId);
  res.status(201).json({ mission });
});

const ALLOWED_TRANSITIONS: Record<MissionStatus, MissionStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['EN_ROUTE', 'CANCELLED'],
  EN_ROUTE: ['ARRIVED', 'COMPLETED', 'CANCELLED'],
  ARRIVED: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  REJECTED: [],
};

app.patch('/v1/missions/:missionId/status', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const mission = state.missions.find((m) => m.id === req.params.missionId);
  if (!mission) {
    res.status(404).json({ error: 'Mission not found.' });
    return;
  }
  const toStatus = req.body?.toStatus as MissionStatus;
  if (!ALLOWED_TRANSITIONS[mission.status]?.includes(toStatus)) {
    res.status(409).json({
      error: `Invalid transition from ${mission.status} to ${toStatus}.`,
    });
    return;
  }
  if ((toStatus === 'APPROVED' || toStatus === 'REJECTED') && actor.role === 'EMPLOYEE') {
    res.status(403).json({ error: 'Only managers or admins can approve or reject missions.' });
    return;
  }

  const fromStatus = mission.status;
  mission.status = toStatus;
  const nowIso = new Date().toISOString();
  if (toStatus === 'EN_ROUTE' && !mission.startedAt) mission.startedAt = nowIso;
  if (toStatus === 'COMPLETED') mission.completedAt = nowIso;

  mission.history.push({
    fromStatus,
    toStatus,
    changedBy: actor.id,
    reason: String(req.body?.reason ?? `Transitioned to ${toStatus}`),
    createdAt: nowIso,
  });

  const live = state.livePositions.find((p) => p.employeeId === mission.employeeId);
  if (live) {
    live.status = toStatus === 'COMPLETED' ? 'STANDBY' : toStatus;
    live.missionId = toStatus === 'COMPLETED' ? null : mission.id;
    live.recordedAt = nowIso;
    broadcastToManagers({ type: 'LOCATION_UPDATE', payload: live }, mission.employeeId);
  }

  appendAudit(
    actor,
    'MISSION_STATUS_CHANGED',
    'missions',
    mission.referenceCode,
    `تغيير حالة المهمة من ${fromStatus} إلى ${toStatus}.`,
    `Mission transitioned from ${fromStatus} to ${toStatus}.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  broadcastToManagers({ type: 'MISSION_UPDATED', payload: mission }, mission.employeeId);
  res.json({ missionId: mission.id, fromStatus, toStatus, updatedAt: nowIso, mission });
});

app.get('/v1/missions/:missionId/trail', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const mission = state.missions.find((m) => m.id === req.params.missionId);
  if (!mission) {
    res.status(404).json({ error: 'Mission not found.' });
    return;
  }
  if (actor.role === 'EMPLOYEE' && mission.employeeId !== actor.id) {
    res.status(403).json({ error: 'Cannot inspect another employee trail.' });
    return;
  }
  const points = state.trails[mission.id] ?? [];
  res.json({ missionId: mission.id, pointCount: points.length, points });
});

app.post('/v1/tracking/pings/batch', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor } = ctx;
  const missionId = String(req.body?.missionId ?? '');
  const pings = Array.isArray(req.body?.pings) ? req.body.pings : [];
  let accepted = 0;
  let rejectedMock = 0;
  let duplicatesSkipped = 0;

  if (missionId && !state.trails[missionId]) state.trails[missionId] = [];
  const trail = missionId ? state.trails[missionId] : [];

  for (const p of pings) {
    if (p.isMockLocation) {
      rejectedMock++;
      continue;
    }
    const exists = trail.some((t) => t.capturedAt === p.capturedAt);
    if (exists) {
      duplicatesSkipped++;
      continue;
    }
    trail.push({
      userId: actor.id,
      missionId: missionId || null,
      lat: Number(p.lat),
      lng: Number(p.lng),
      accuracyM: Number(p.accuracyM ?? 12),
      speedMps: Number(p.speedMps ?? 0),
      bearingDeg: Number(p.bearingDeg ?? 0),
      batteryPct: Number(p.batteryPct ?? 75),
      isMockLocation: false,
      capturedAt: String(p.capturedAt ?? new Date().toISOString()),
      recordedAt: new Date().toISOString(),
    });
    accepted++;
  }
  saveState(state);
  res.status(202).json({ accepted, rejectedMock, duplicatesSkipped });
});

app.get('/v1/notifications', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const { actor, locale } = ctx;
  const items =
    actor.role === 'SUPER_ADMIN'
      ? state.notifications
      : state.notifications.filter((n) => n.recipientId === actor.id || actor.role === 'DIRECT_MANAGER');
  res.json({
    unreadCount: items.filter((n) => !n.readAt).length,
    locale,
    items,
  });
});

app.post('/v1/notifications/:id/read', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  const notif = state.notifications.find((n) => n.id === req.params.id);
  if (notif) {
    if (ctx.actor.role !== 'SUPER_ADMIN' && notif.recipientId !== ctx.actor.id && ctx.actor.role !== 'DIRECT_MANAGER') {
      res.status(403).json({ error: 'Cannot modify another user notification.' });
      return;
    }
    notif.readAt = new Date().toISOString();
    saveState(state);
  }
  res.json({ updated: Boolean(notif) });
});

// --- Administration CRUD: Users, Roles, Permissions (SUPER_ADMIN only) ---
function requireSuperAdmin(req: Request, res: Response): UserRecord | null {
  const ctx = requireAuth(req, res);
  if (!ctx) return null;
  const { actor } = ctx;
  if (actor.role !== 'SUPER_ADMIN') {
    res.status(403).json({
      error: req.header('accept-language')?.toLowerCase().startsWith('ar')
        ? 'يتطلب هذا الإجراء صلاحية المشرف العام (SUPER_ADMIN).'
        : 'SUPER_ADMIN privileges required for this action.',
    });
    return null;
  }
  return actor;
}

app.get('/v1/admin/roles', (req: Request, res: Response) => {
  if (!requireSuperAdmin(req, res)) return;
  res.json({ roles: state.roles, permissions: state.permissions });
});

app.post('/v1/admin/users', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const fullNameEn = String(req.body?.fullNameEn ?? '').trim();
  const fullNameAr = String(req.body?.fullNameAr ?? fullNameEn).trim();
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password ?? '');
  const employeeCode = String(req.body?.employeeCode ?? `EMP-${Math.floor(1200 + Math.random() * 8000)}`).trim().toUpperCase();
  const mobileNumber = String(req.body?.mobileNumber ?? '').trim();
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const roleCode = String(req.body?.role ?? 'EMPLOYEE').trim();
  const workerCategory = (req.body?.workerCategory as WorkerCategoryCode) ?? 'WHITE_COLLAR';
  const status = (req.body?.status as UserStatus) ?? 'ACTIVE';
  const managerId = req.body?.managerId ? String(req.body.managerId) : null;
  const preferredLocale = req.body?.preferredLocale === 'ar' ? 'ar' : 'en';
  const customPermissions: string[] = Array.isArray(req.body?.customPermissions)
    ? req.body.customPermissions.filter((id: unknown) => typeof id === 'string')
    : [];

  if (!fullNameEn && !fullNameAr) {
    res.status(400).json({ error: 'Employee name is required.' });
    return;
  }
  if (!isValidUsername(username)) {
    res.status(400).json({
      error: 'Username is required (3–40 chars: lowercase letters, numbers, dot, dash, or underscore).',
    });
    return;
  }
  if (state.users.some((u) => u.username.toLowerCase() === username)) {
    res.status(409).json({ error: 'Username is already taken.' });
    return;
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobileNumber)) {
    res.status(400).json({ error: 'Mobile number must be valid E.164 format (e.g. +201012345678).' });
    return;
  }
  if (state.users.some((u) => u.mobileNumber === mobileNumber)) {
    res.status(409).json({ error: 'Mobile number is already registered.' });
    return;
  }
  if (state.users.some((u) => u.employeeCode.toUpperCase() === employeeCode)) {
    res.status(409).json({ error: 'Employee code already exists.' });
    return;
  }
  if (!state.roles.some((r) => r.code === roleCode)) {
    res.status(400).json({ error: 'Selected role does not exist.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const newUser: UserRecord = {
    id: `u-${crypto.randomUUID().slice(0, 8)}`,
    username,
    employeeCode,
    fullNameAr: fullNameAr || fullNameEn,
    fullNameEn: fullNameEn || fullNameAr,
    mobileNumber,
    email: email || `${employeeCode.toLowerCase()}@mecg.eg`,
    role: roleCode,
    workerCategory,
    departmentCode: String(req.body?.departmentCode ?? 'FIELD_OPS'),
    departmentNameAr: String(req.body?.departmentNameAr ?? 'العمليات الميدانية'),
    departmentNameEn: String(req.body?.departmentNameEn ?? 'Field Operations'),
    managerId,
    preferredLocale,
    status,
    biometricEnrolled: false,
    strongBoxBacked: false,
    deviceId: `dev-${crypto.randomUUID().slice(0, 6)}`,
    deviceModel: req.body?.deviceModel ? String(req.body.deviceModel) : 'Pending enrollment',
    deviceRevokedAt: null,
    lastSeenAt: nowIso,
    customPermissions,
  };

  const prevAuditLen = state.auditLogs.length;
  const prevNextAuditId = state.nextAuditId;
  state.users.unshift(newUser);
  state.credentials[newUser.id] = hashPassword(password);
  appendAudit(
    actor,
    'USER_CREATED',
    'users',
    newUser.employeeCode,
    `إضافة المستخدم ${newUser.fullNameAr} (@${newUser.username}) بدور ${newUser.role}.`,
    `Created user ${newUser.fullNameEn} (@${newUser.username}) with role ${newUser.role}.`,
    req.ip ?? '127.0.0.1'
  );
  if (!saveState(state)) {
    state.users = state.users.filter((u) => u.id !== newUser.id);
    delete state.credentials[newUser.id];
    state.auditLogs.splice(0, state.auditLogs.length - prevAuditLen);
    state.nextAuditId = prevNextAuditId;
    res.status(500).json({ error: 'Failed to persist new user to server storage.' });
    return;
  }
  res.status(201).json({ user: sanitizeUser(newUser) });
});

app.patch('/v1/admin/users/:userId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const target = state.users.find((u) => u.id === req.params.userId);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const body = req.body ?? {};
  if (typeof body.role === 'string') {
    if (!state.roles.some((r) => r.code === body.role)) {
      res.status(400).json({ error: 'Selected role does not exist.' });
      return;
    }
    if (target.role === 'SUPER_ADMIN' && body.role !== 'SUPER_ADMIN') {
      const adminCount = state.users.filter((u) => u.role === 'SUPER_ADMIN').length;
      if (adminCount <= 1) {
        res.status(409).json({ error: 'Cannot remove the last SUPER_ADMIN user.' });
        return;
      }
    }
    target.role = body.role;
  }
  if (typeof body.fullNameEn === 'string' && body.fullNameEn.trim()) target.fullNameEn = body.fullNameEn.trim();
  if (typeof body.fullNameAr === 'string' && body.fullNameAr.trim()) target.fullNameAr = body.fullNameAr.trim();
  if (typeof body.employeeCode === 'string' && body.employeeCode.trim()) target.employeeCode = body.employeeCode.trim().toUpperCase();
  if (typeof body.mobileNumber === 'string' && body.mobileNumber.trim()) {
    const mobile = body.mobileNumber.trim();
    if (!/^\+[1-9][0-9]{7,14}$/.test(mobile)) {
      res.status(400).json({ error: 'Mobile number must be valid E.164 format (e.g. +201012345678).' });
      return;
    }
    const duplicate = state.users.some((u) => u.id !== target.id && u.mobileNumber === mobile);
    if (duplicate) {
      res.status(409).json({ error: 'Mobile number already used by another user.' });
      return;
    }
    target.mobileNumber = mobile;
  }
  if (typeof body.email === 'string' && body.email.trim()) target.email = body.email.trim().toLowerCase();
  if (typeof body.workerCategory === 'string') target.workerCategory = body.workerCategory as WorkerCategoryCode;
  if (typeof body.status === 'string') target.status = body.status as UserStatus;
  if (body.managerId === null || typeof body.managerId === 'string') target.managerId = body.managerId || null;
  if (body.preferredLocale === 'ar' || body.preferredLocale === 'en') target.preferredLocale = body.preferredLocale;
  if (typeof body.username === 'string' && body.username.trim()) {
    const nextUsername = normalizeUsername(body.username);
    if (!isValidUsername(nextUsername)) {
      res.status(400).json({
        error: 'Username must be 3–40 chars (lowercase letters, numbers, dot, dash, or underscore).',
      });
      return;
    }
    if (state.users.some((u) => u.id !== target.id && u.username.toLowerCase() === nextUsername)) {
      res.status(409).json({ error: 'Username is already taken by another user.' });
      return;
    }
    target.username = nextUsername;
  }
  if (typeof body.password === 'string' && body.password.length > 0) {
    const pwErr = validatePasswordStrength(body.password);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }
    state.credentials[target.id] = hashPassword(body.password);
    delete state.passwordResetRequests[target.id];
    revokeUserSessions(target.id);
  }
  if (Array.isArray(body.customPermissions)) {
    const validIds = new Set(state.permissions.map((p) => p.id));
    target.customPermissions = body.customPermissions.filter(
      (id: unknown): id is string => typeof id === 'string' && validIds.has(id)
    );
  }
  target.lastSeenAt = new Date().toISOString();

  appendAudit(
    actor,
    'USER_UPDATED',
    'users',
    target.employeeCode,
    `تعديل بيانات وصلاحيات المستخدم ${target.fullNameAr} (@${target.username}).`,
    `Updated user ${target.fullNameEn} (@${target.username}) and permission assignments.`,
    req.ip ?? '127.0.0.1'
  );
  if (!saveState(state)) {
    res.status(500).json({ error: 'Failed to persist user changes to server storage.' });
    return;
  }
  res.json({ user: sanitizeUser(target) });
});

app.delete('/v1/admin/users/:userId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const idx = state.users.findIndex((u) => u.id === req.params.userId);
  if (idx === -1) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const target = state.users[idx];
  if (target.id === actor.id) {
    res.status(409).json({ error: 'Cannot delete the currently active user account.' });
    return;
  }
  if (target.role === 'SUPER_ADMIN') {
    const adminCount = state.users.filter((u) => u.role === 'SUPER_ADMIN').length;
    if (adminCount <= 1) {
      res.status(409).json({ error: 'Cannot delete the last SUPER_ADMIN user.' });
      return;
    }
  }

  state.users.splice(idx, 1);
  delete state.credentials[target.id];
  delete state.passwordResetRequests[target.id];
  revokeUserSessions(target.id);
  state.livePositions = state.livePositions.filter((p) => p.employeeId !== target.id);
  appendAudit(
    actor,
    'USER_DELETED',
    'users',
    target.employeeCode,
    `حذف المستخدم ${target.fullNameAr} (${target.employeeCode}).`,
    `Deleted user ${target.fullNameEn} (${target.employeeCode}).`,
    req.ip ?? '127.0.0.1'
  );
  if (!saveState(state)) {
    res.status(500).json({ error: 'Failed to persist user deletion to server storage.' });
    return;
  }
  res.json({ deleted: true, userId: target.id });
});

app.post('/v1/admin/roles', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const code = String(req.body?.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const nameEn = String(req.body?.nameEn ?? '').trim();
  const nameAr = String(req.body?.nameAr ?? nameEn).trim();
  const hierarchyLevel = Math.max(1, Math.min(100, Number(req.body?.hierarchyLevel ?? 20)));
  if (!code || (!nameEn && !nameAr)) {
    res.status(400).json({ error: 'Role code and name are required.' });
    return;
  }
  if (state.roles.some((r) => r.code === code)) {
    res.status(409).json({ error: 'Role code already exists.' });
    return;
  }

  const validPermIds = new Set(state.permissions.map((p) => p.id));
  const permissions = Array.isArray(req.body?.permissions)
    ? req.body.permissions
        .filter((b: { permissionId?: string }) => b?.permissionId && validPermIds.has(b.permissionId))
        .map((b: { permissionId: string; scope?: PermissionScope }) => ({
          permissionId: b.permissionId,
          scope: (b.scope === 'GLOBAL' || b.scope === 'DIRECT_TEAM' || b.scope === 'SELF'
            ? b.scope
            : 'SELF') as PermissionScope,
        }))
    : [];

  const role: RoleDefinition = {
    id: `role-${crypto.randomUUID().slice(0, 8)}`,
    code,
    nameAr: nameAr || nameEn,
    nameEn: nameEn || nameAr,
    hierarchyLevel,
    isSystem: false,
    permissions,
  };

  state.roles.push(role);
  appendAudit(
    actor,
    'ROLE_CREATED',
    'roles',
    role.code,
    `إنشاء دور جديد: ${role.nameAr} (${role.code}).`,
    `Created role ${role.nameEn} (${role.code}) with ${role.permissions.length} permissions.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.status(201).json({ role });
});

app.patch('/v1/admin/roles/:roleId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const role = state.roles.find((r) => r.id === req.params.roleId);
  if (!role) {
    res.status(404).json({ error: 'Role not found.' });
    return;
  }
  const body = req.body ?? {};
  if (typeof body.nameEn === 'string' && body.nameEn.trim()) role.nameEn = body.nameEn.trim();
  if (typeof body.nameAr === 'string' && body.nameAr.trim()) role.nameAr = body.nameAr.trim();
  if (typeof body.hierarchyLevel === 'number') {
    role.hierarchyLevel = Math.max(1, Math.min(100, Math.round(body.hierarchyLevel)));
  }
  if (Array.isArray(body.permissions)) {
    const validPermIds = new Set(state.permissions.map((p) => p.id));
    role.permissions = body.permissions
      .filter((b: { permissionId?: string }) => b?.permissionId && validPermIds.has(b.permissionId))
      .map((b: { permissionId: string; scope?: PermissionScope }) => ({
        permissionId: b.permissionId,
        scope: (b.scope === 'GLOBAL' || b.scope === 'DIRECT_TEAM' || b.scope === 'SELF'
          ? b.scope
          : 'SELF') as PermissionScope,
      }));
  }

  appendAudit(
    actor,
    'ROLE_UPDATED',
    'roles',
    role.code,
    `تعديل الدور ${role.nameAr} (${role.permissions.length} صلاحيات).`,
    `Updated role ${role.nameEn} (${role.permissions.length} permissions).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ role });
});

app.delete('/v1/admin/roles/:roleId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const idx = state.roles.findIndex((r) => r.id === req.params.roleId);
  if (idx === -1) {
    res.status(404).json({ error: 'Role not found.' });
    return;
  }
  const role = state.roles[idx];
  if (role.code === 'SUPER_ADMIN') {
    res.status(409).json({ error: 'SUPER_ADMIN role cannot be deleted.' });
    return;
  }
  const assignedCount = state.users.filter((u) => u.role === role.code).length;
  if (assignedCount > 0) {
    res.status(409).json({
      error: `Cannot delete role "${role.code}" while ${assignedCount} user(s) are assigned to it. Reassign those users first.`,
    });
    return;
  }

  state.roles.splice(idx, 1);
  appendAudit(
    actor,
    'ROLE_DELETED',
    'roles',
    role.code,
    `حذف الدور ${role.nameAr} (${role.code}).`,
    `Deleted role ${role.nameEn} (${role.code}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ deleted: true, roleId: role.id });
});

app.post('/v1/admin/permissions', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const code = String(req.body?.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const domain = String(req.body?.domain ?? 'general').trim().toLowerCase();
  const nameEn = String(req.body?.nameEn ?? '').trim();
  const nameAr = String(req.body?.nameAr ?? nameEn).trim();
  if (!code || (!nameEn && !nameAr)) {
    res.status(400).json({ error: 'Permission code and name are required.' });
    return;
  }
  if (state.permissions.some((p) => p.code === code)) {
    res.status(409).json({ error: 'Permission code already exists.' });
    return;
  }

  const perm: PermissionRecord = {
    id: `perm-${crypto.randomUUID().slice(0, 8)}`,
    code,
    domain: domain || 'general',
    nameAr: nameAr || nameEn,
    nameEn: nameEn || nameAr,
    descriptionAr: String(req.body?.descriptionAr ?? ''),
    descriptionEn: String(req.body?.descriptionEn ?? ''),
  };

  state.permissions.push(perm);
  appendAudit(
    actor,
    'PERMISSION_CREATED',
    'permissions',
    perm.code,
    `إضافة صلاحية جديدة: ${perm.nameAr} (${perm.code}).`,
    `Created permission ${perm.nameEn} (${perm.code}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.status(201).json({ permission: perm });
});

app.patch('/v1/admin/permissions/:permissionId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const perm = state.permissions.find((p) => p.id === req.params.permissionId);
  if (!perm) {
    res.status(404).json({ error: 'Permission not found.' });
    return;
  }
  const body = req.body ?? {};
  if (typeof body.code === 'string' && body.code.trim()) {
    const nextCode = body.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    if (state.permissions.some((p) => p.id !== perm.id && p.code === nextCode)) {
      res.status(409).json({ error: 'Permission code already exists.' });
      return;
    }
    perm.code = nextCode;
  }
  if (typeof body.domain === 'string' && body.domain.trim()) perm.domain = body.domain.trim().toLowerCase();
  if (typeof body.nameEn === 'string' && body.nameEn.trim()) perm.nameEn = body.nameEn.trim();
  if (typeof body.nameAr === 'string' && body.nameAr.trim()) perm.nameAr = body.nameAr.trim();
  if (typeof body.descriptionEn === 'string') perm.descriptionEn = body.descriptionEn.trim();
  if (typeof body.descriptionAr === 'string') perm.descriptionAr = body.descriptionAr.trim();

  appendAudit(
    actor,
    'PERMISSION_UPDATED',
    'permissions',
    perm.code,
    `تعديل الصلاحية ${perm.nameAr} (${perm.code}).`,
    `Updated permission ${perm.nameEn} (${perm.code}).`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ permission: perm });
});

app.delete('/v1/admin/permissions/:permissionId', (req: Request, res: Response) => {
  const actor = requireSuperAdmin(req, res);
  if (!actor) return;

  const idx = state.permissions.findIndex((p) => p.id === req.params.permissionId);
  if (idx === -1) {
    res.status(404).json({ error: 'Permission not found.' });
    return;
  }
  const perm = state.permissions[idx];
  state.permissions.splice(idx, 1);

  // Cascade cleanup from all role bindings and user direct overrides
  for (const role of state.roles) {
    role.permissions = role.permissions.filter((b) => b.permissionId !== perm.id);
  }
  for (const u of state.users) {
    if (Array.isArray(u.customPermissions)) {
      u.customPermissions = u.customPermissions.filter((id) => id !== perm.id);
    }
  }

  appendAudit(
    actor,
    'PERMISSION_DELETED',
    'permissions',
    perm.code,
    `حذف الصلاحية ${perm.nameAr} وإزالتها من الأدوار والمستخدمين.`,
    `Deleted permission ${perm.nameEn} and stripped from role/user assignments.`,
    req.ip ?? '127.0.0.1'
  );
  saveState(state);
  res.json({ deleted: true, permissionId: perm.id });
});

app.get('/v1/admin/audit-logs', (req: Request, res: Response) => {
  const ctx = requireAuth(req, res);
  if (!ctx) return;
  if (ctx.actor.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'SUPER_ADMIN only: immutable audit logs restricted.' });
    return;
  }
  res.json({ items: state.auditLogs });
});

app.post('/v1/auth/register/otp/request', (req: Request, res: Response) => {
  const mobile = String(req.body?.mobileNumber ?? '').trim();
  const locale = req.body?.locale === 'ar' ? 'ar' : 'en';
  if (!/^\+[1-9][0-9]{7,14}$/.test(mobile)) {
    res.status(400).json({ error: 'Mobile number must be valid E.164 format (e.g. +201012345678).' });
    return;
  }
  const now = Date.now();
  const recent = (otpRateWindow.get(mobile) ?? []).filter((t) => now - t < 15 * 60_000);
  if (recent.length >= 3) {
    res.status(429).json({ error: 'Rate limit exceeded: max 3 OTP requests per 15 minutes.' });
    return;
  }
  recent.push(now);
  otpRateWindow.set(mobile, recent);

  const otpPreviewHash = crypto.createHash('sha256').update(`${mobile}:${now}`).digest('hex').slice(0, 16);
  res.json({
    requestId: crypto.randomUUID(),
    expiresInSeconds: 180,
    retryAfterSeconds: 60,
    hashPrefix: `hmac-sha256:${otpPreviewHash}`,
    message:
      locale === 'ar'
        ? 'تم إرسال رمز التحقق (محاكاة آمنة عبر Unifonic SMS)'
        : 'Verification code dispatched (sandboxed Unifonic SMS simulation)',
  });
});

app.post('/v1/auth/biometric/challenge', (req: Request, res: Response) => {
  const deviceId = String(req.body?.deviceId ?? 'dev-emp-01');
  const challengeId = crypto.randomUUID();
  const nonceB64 = crypto.randomBytes(32).toString('base64url');
  biometricChallenges.set(challengeId, {
    deviceId,
    nonceB64,
    expiresAtMs: Date.now() + 60_000,
    used: false,
  });
  res.json({ challengeId, deviceId, nonceB64, expiresInSeconds: 60 });
});

app.post('/v1/tracking/simulation/toggle', (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  telemetryRunning = typeof req.body?.running === 'boolean' ? req.body.running : !telemetryRunning;
  broadcastToManagers({ type: 'TELEMETRY_STATE', running: telemetryRunning });
  res.json({ running: telemetryRunning });
});

// Express JSON error guard
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[API Error]', err);
  res.status(500).json({ error: 'Internal server error' });
});

async function startServer() {
  const httpServer = http.createServer(app);

  // Attach WebSocket Tracking Hub on port 3000 (authenticates via Sec-WebSocket-Protocol: bearer, <token>)
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => {
      if (protocols.has('bearer')) return 'bearer';
      return false;
    },
  });

  function extractWsToken(req: http.IncomingMessage): string | null {
    const protoHeader = String(req.headers['sec-websocket-protocol'] ?? '');
    const parts = protoHeader.split(',').map((p) => p.trim());
    if (parts[0] === 'bearer' && parts[1]) return parts[1];
    return null;
  }

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`).pathname;
    if (pathname === '/v1/ws/tracking/manager' || pathname === '/v1/ws/tracking/employee') {
      const wsUser = getAuthenticatedUserFromToken(extractWsToken(req));
      if (!wsUser) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, pathname, wsUser);
      });
    }
    // Let Vite/platform ignore non-tracking upgrades
  });

  wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, pathname?: string, wsUser?: UserRecord) => {
    if (!wsUser) {
      ws.close(4001, 'Unauthorized');
      return;
    }
    const actorId = wsUser.id;

    if (pathname === '/v1/ws/tracking/employee') {
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'PING') {
            const empId = actorId;
            const live = state.livePositions.find((p) => p.employeeId === empId);
            const mission = live?.missionId ? state.missions.find((m) => m.id === live.missionId) : undefined;
            const lat = Number(msg.lat);
            const lng = Number(msg.lng);
            const dist = mission ? haversineMeters(lat, lng, mission.destinationLat, mission.destinationLng) : 0;
            const within = mission ? dist <= mission.geofenceRadiusM : true;
            const nowIso = new Date().toISOString();

            if (live) {
              live.lat = lat;
              live.lng = lng;
              live.isMockLocation = Boolean(msg.isMockLocation);
              live.distanceFromTargetM = dist;
              live.withinGeofence = within;
              live.recordedAt = nowIso;
              if (mission) {
                if (!state.trails[mission.id]) state.trails[mission.id] = [];
                state.trails[mission.id].push({
                  userId: empId,
                  missionId: mission.id,
                  lat,
                  lng,
                  accuracyM: Number(msg.accuracyM ?? 9),
                  speedMps: Number(msg.speedMps ?? 8),
                  bearingDeg: Number(msg.bearingDeg ?? 0),
                  batteryPct: Number(msg.batteryPct ?? live.batteryPct),
                  isMockLocation: live.isMockLocation,
                  capturedAt: nowIso,
                  recordedAt: nowIso,
                });
              }
              broadcastToManagers({ type: 'LOCATION_UPDATE', payload: live }, empId);
            }

            ws.send(
              JSON.stringify({
                type: 'ACK',
                recordedAt: nowIso,
                withinGeofence: within,
                distanceMeters: dist,
                nextRecommendedIntervalSec: 15,
              })
            );
          }
        } catch {
          // Ignore malformed WS frame
        }
      });
      return;
    }

    // Manager Live Map Room (actor bound to verified session token)
    const meta: ManagerSocketMeta = { ws, actorId };
    managerClients.add(meta);

    ws.send(
      JSON.stringify({
        type: 'CONNECTED',
        telemetryRunning,
        positions: scopeLivePositions(wsUser),
        serverTimeUtc: new Date().toISOString(),
      })
    );

    ws.on('close', () => {
      managerClients.delete(meta);
    });
  });

  // Server-authoritative live GPS broadcast loop for EN_ROUTE missions
  const routeStepMs = 4000;
  setInterval(() => {
    if (!telemetryRunning || managerClients.size === 0) return;

    for (const live of state.livePositions) {
      if (live.status !== 'EN_ROUTE' || !live.missionId) continue;
      const mission = state.missions.find((m) => m.id === live.missionId);
      if (!mission) continue;

      const dLat = mission.destinationLat - live.lat;
      const dLng = mission.destinationLng - live.lng;
      const distMeters = haversineMeters(live.lat, live.lng, mission.destinationLat, mission.destinationLng);

      if (distMeters > 220) {
        // Advance ~8% closer with slight realistic road jitter
        const step = 0.065;
        const jitterLat = (Math.random() - 0.5) * 0.0005;
        const jitterLng = (Math.random() - 0.5) * 0.0005;
        live.lat = Number((live.lat + dLat * step + jitterLat).toFixed(5));
        live.lng = Number((live.lng + dLng * step + jitterLng).toFixed(5));
        live.bearingDeg = Math.round(((Math.atan2(dLng, dLat) * 180) / Math.PI + 360) % 360);
        live.speedMps = Number((9.5 + Math.random() * 4.2).toFixed(1));
      } else {
        // Smooth loop back to route start waypoint so map stays continuously alive
        const trail = state.trails[mission.id];
        if (trail && trail.length > 0) {
          live.lat = trail[0].lat;
          live.lng = trail[0].lng;
          trail.splice(1);
        }
      }

      const newDist = haversineMeters(live.lat, live.lng, mission.destinationLat, mission.destinationLng);
      live.distanceFromTargetM = newDist;
      live.withinGeofence = newDist <= mission.geofenceRadiusM;
      live.recordedAt = new Date().toISOString();

      if (!state.trails[mission.id]) state.trails[mission.id] = [];
      state.trails[mission.id].push({
        userId: live.employeeId,
        missionId: mission.id,
        lat: live.lat,
        lng: live.lng,
        accuracyM: live.accuracyM,
        speedMps: live.speedMps,
        bearingDeg: live.bearingDeg,
        batteryPct: live.batteryPct,
        isMockLocation: live.isMockLocation,
        capturedAt: live.recordedAt,
        recordedAt: live.recordedAt,
      });
      if (state.trails[mission.id].length > 40) {
        state.trails[mission.id].shift();
      }

      broadcastToManagers({ type: 'LOCATION_UPDATE', payload: live }, live.employeeId);
    }
  }, routeStepMs);

  // Vite Dev Middleware or Static Production Build
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8's /@vite/client still calls transport.connect() against port 24678
    // even when hmr/ws are false in middleware mode. Disable both the connect
    // attempt and HMR send errors so neither "WebSocket closed without opened."
    // nor "SendBeforeConnectError" fires when plugins call import.meta.hot.send().
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) return next();
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in middleware mode */'
          )
          .replace(
            'throw new SendBeforeConnectError("send was called before connect");',
            'return;'
          )
          .replace(
            'wsTransport.send(data);',
            'return;'
          );
        res.setHeader('Cache-Control', 'no-cache');
        res.type('application/javascript').send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`FieldMission server listening on http://localhost:${PORT}`);
  });
}

startServer();
