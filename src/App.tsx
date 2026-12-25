import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  Briefcase,
  ClipboardList,
  Code2,
  Info,
  Languages,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPinCheck,
  Menu,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  TableProperties,
  Users,
  X,
} from 'lucide-react';
import type {
  AppBrandingConfig,
  AppLocale,
  BootstrapPayload,
  CairoSitePreset,
  DirectorySyncSnapshot,
  UserRecord,
  WorkerCategoryPolicy,
} from './types';
import { auth } from './firebase';
import {
  applyAppBrandingToDocument,
  getBrandDisplayName,
  getBrandSlogan,
  readCachedBranding,
  writeCachedBranding,
} from './branding';
import {
  getPublicAppStatus,
  isWorkspaceMetaSeeded,
  loadWorkspaceBootstrap,
  refreshAttendanceSlice,
  resolveAuthUser,
  subscribeAppBranding,
  subscribeDirectoryFromDatabase,
  subscribeOperationsFromDatabase,
  syncDirectoryFromDatabase,
  updateMyLocalePref,
} from './firestoreRepo';
import { getRoleLabel, t } from './i18n';
import {
  canAccessNavView,
  getDefaultNavView,
  hasPermission,
  resolveEffectivePermissions,
  type NavViewId,
} from './permissions';
import { flushOfflineAttendanceQueue } from './offlineSync';
import { AuthScreen, type AuthScreenGateState } from './components/AuthScreen';
import { ExecutiveDashboardView } from './components/ExecutiveDashboardView';
import { LiveMapView } from './components/LiveMapView';
import { CheckInWeatherView } from './components/CheckInWeatherView';
import { MissionsView } from './components/MissionsView';
import { MissionsRegisteredView } from './components/MissionsRegisteredView';
import { AttendanceLedgerView } from './components/AttendanceLedgerView';
import { TeamPoliciesView } from './components/TeamPoliciesView';
import { AdminSectionView } from './components/AdminSectionView';
import { AuditSecurityView } from './components/AuditSecurityView';
import { BlueprintApiView } from './components/BlueprintApiView';
import { UserSettingsView } from './components/UserSettingsView';
import { AboutView } from './components/AboutView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

type NavView = NavViewId;

type AuthGateState = AuthScreenGateState;

export default function App() {
  const [locale, setLocale] = useState<AppLocale>(() => {
    const saved = localStorage.getItem('fm_locale');
    return saved === 'ar' ? 'ar' : 'en';
  });
  const [authReady, setAuthReady] = useState(false);
  const [systemInitialized, setSystemInitialized] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authState, setAuthState] = useState<AuthGateState>('SIGNED_OUT');
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionUser, setSessionUser] = useState<UserRecord | null>(null);
  const authBusyRef = useRef(false);
  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showCreateMissionModal, setShowCreateMissionModal] = useState(false);

  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [sites, setSites] = useState<CairoSitePreset[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncingDirectory, setSyncingDirectory] = useState(false);
  const [syncingOfflineQueue, setSyncingOfflineQueue] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [telemetryRunning, setTelemetryRunning] = useState(true);
  const [pageVisible, setPageVisible] = useState<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const [branding, setBranding] = useState<AppBrandingConfig>(() => readCachedBranding());

  const copy = t(locale);
  const brandName = getBrandDisplayName(branding, locale);
  const brandSlogan = getBrandSlogan(branding, locale);

  // Sync HTML dir/lang for runtime Arabic RTL & English LTR switching
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    localStorage.setItem('fm_locale', locale);
  }, [locale]);

  // Apply live branding colors, document title, theme-color meta, and favicon
  useEffect(() => {
    applyAppBrandingToDocument(branding, locale);
    writeCachedBranding(branding);
  }, [branding, locale]);

  // Subscribe to public branding document so both sign-in and workspace update live
  useEffect(() => {
    return subscribeAppBranding((next) => {
      setBranding(next);
    });
  }, []);

  const loadSites = useCallback(async () => {
    try {
      const res = await fetch('/v1/sites');
      if (res.ok) {
        const json = (await res.json()) as { sites?: CairoSitePreset[] };
        if (Array.isArray(json.sites)) {
          setSites(json.sites);
        }
      }
    } catch {
      // Optional site presets fail gracefully
    }
  }, []);

  const loadBootstrapFor = useCallback(
    async (user: UserRecord) => {
      try {
        const [boot] = await Promise.all([
          loadWorkspaceBootstrap(user),
          sites.length === 0 ? loadSites() : Promise.resolve(),
        ]);
        setData(boot);
        setSessionUser(boot.actor);
        setRegistrationEnabled(boot.registrationEnabled);
        setLastSyncedAt(boot.serverTimeUtc);
        setLoadError(null);
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Failed to load FieldMission workspace state.'
        );
      } finally {
        setLoading(false);
      }
    },
    [sites.length, loadSites]
  );

  const loadBootstrap = useCallback(async () => {
    if (!sessionUser) return;
    await loadBootstrapFor(sessionUser);
  }, [sessionUser, loadBootstrapFor]);

  const refreshAttendanceOnly = useCallback(async () => {
    if (!sessionUser) return;
    try {
      const latestAttendance = await refreshAttendanceSlice({
        id: sessionUser.id,
        role: sessionUser.role,
      });
      setData((prev) => (prev ? { ...prev, attendance: latestAttendance } : prev));
      setLastSyncedAt(new Date().toISOString());
    } catch {
      // Fallback to full refresh only if slice fetch fails
      await loadBootstrapFor(sessionUser);
    }
  }, [sessionUser, loadBootstrapFor]);

  const handleSyncDirectory = useCallback(async (): Promise<DirectorySyncSnapshot> => {
    const activeActor = data?.actor ?? sessionUser;
    if (!activeActor) {
      throw new Error('No active user session to sync.');
    }
    setSyncingDirectory(true);
    try {
      const snapshot = await syncDirectoryFromDatabase(activeActor);
      setData((prev) => {
        if (!prev) return prev;
        const freshActor =
          snapshot.users.find((u) => u.id === prev.actor.id) ?? prev.actor;
        return {
          ...prev,
          actor: freshActor,
          departments: snapshot.departments,
          jobTitles: snapshot.jobTitles,
          users: snapshot.users,
          roles: snapshot.roles,
          permissions: snapshot.permissions,
          branches: snapshot.branches,
          shiftSchedules: snapshot.shiftSchedules,
          registrationEnabled: snapshot.registrationEnabled,
          serverTimeUtc: snapshot.syncedAt,
        };
      });
      setSessionUser((prev) =>
        prev ? snapshot.users.find((u) => u.id === prev.id) ?? prev : prev
      );
      setRegistrationEnabled(snapshot.registrationEnabled);
      setLastSyncedAt(snapshot.syncedAt);
      return snapshot;
    } finally {
      setSyncingDirectory(false);
    }
  }, [data?.actor, sessionUser]);

  // Real-time Firestore listeners for departments, job titles, users (managers), roles, permissions, and branches
  const activeUserId = sessionUser?.id ?? null;
  const activeUserRole = sessionUser?.role ?? null;
  const activeUserStatus = sessionUser?.status ?? null;
  const authUidForSync = firebaseUser?.uid ?? null;
  const hasBootstrapData = Boolean(data);

  useEffect(() => {
    if (!authUidForSync || !activeUserId || !activeUserRole || activeUserStatus !== 'ACTIVE' || !hasBootstrapData) {
      return;
    }
    return subscribeDirectoryFromDatabase(
      { id: activeUserId, role: activeUserRole },
      {
        onDepartments: (departments) => {
          setData((prev) => (prev ? { ...prev, departments } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onJobTitles: (jobTitles) => {
          setData((prev) => (prev ? { ...prev, jobTitles } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onBranches: (branches) => {
          setData((prev) => (prev ? { ...prev, branches } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onShiftSchedules: (shiftSchedules) => {
          setData((prev) => (prev ? { ...prev, shiftSchedules } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onRoles: (roles) => {
          setData((prev) => (prev ? { ...prev, roles } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onPermissions: (permissions) => {
          setData((prev) => (prev ? { ...prev, permissions } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onUsers: (users) => {
          setData((prev) => {
            if (!prev) return prev;
            const freshActor = users.find((u) => u.id === prev.actor.id) ?? prev.actor;
            return { ...prev, actor: freshActor, users };
          });
          setSessionUser((prev) =>
            prev ? users.find((u) => u.id === prev.id) ?? prev : prev
          );
          setLastSyncedAt(new Date().toISOString());
        },
        onError: (err) => {
          console.error('Directory sync listener error:', err);
        },
      }
    );
  }, [authUidForSync, activeUserId, activeUserRole, activeUserStatus, hasBootstrapData]);

  // Pause live operational Firestore listeners when tab is hidden to conserve free-tier quota
  useEffect(() => {
    const onVisibility = () => {
      setPageVisible(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Bounded real-time listeners for Live Positions, Missions, and Notifications
  useEffect(() => {
    if (
      !authUidForSync ||
      !activeUserId ||
      !activeUserRole ||
      activeUserStatus !== 'ACTIVE' ||
      !hasBootstrapData ||
      !telemetryRunning ||
      !pageVisible
    ) {
      return;
    }
    return subscribeOperationsFromDatabase(
      { id: activeUserId, role: activeUserRole },
      {
        onLivePositions: (livePositions) => {
          setData((prev) => (prev ? { ...prev, livePositions } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onMissions: (missions) => {
          setData((prev) => (prev ? { ...prev, missions } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onNotifications: (notifications) => {
          setData((prev) => (prev ? { ...prev, notifications } : prev));
          setLastSyncedAt(new Date().toISOString());
        },
        onError: (err) => {
          console.error('Operational sync listener error:', err);
        },
      }
    );
  }, [
    authUidForSync,
    activeUserId,
    activeUserRole,
    activeUserStatus,
    hasBootstrapData,
    telemetryRunning,
    pageVisible,
  ]);

  // Check public bootstrap status and listen to Firebase Auth state
  useEffect(() => {
    let active = true;
    let initDone = false;
    let authDone = false;
    const markReady = () => {
      if (active && initDone && authDone) {
        setAuthReady(true);
      }
    };

    getPublicAppStatus()
      .then((pub) => {
        if (!active) return;
        setSystemInitialized(pub.initialized);
        setRegistrationEnabled(pub.registrationEnabled);
      })
      .catch(() => {
        if (!active) return;
        setSystemInitialized(false);
        setRegistrationEnabled(true);
      })
      .finally(() => {
        initDone = true;
        markReady();
      });

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;
      setAuthError(null);
      if (!fbUser) {
        setFirebaseUser(null);
        setSessionUser(null);
        setData(null);
        setLoadError(null);
        setLoading(false);
        setAuthState('SIGNED_OUT');
        getPublicAppStatus()
          .then((pub) => {
            if (!active) return;
            setSystemInitialized(pub.initialized);
            setRegistrationEnabled(pub.registrationEnabled);
          })
          .catch(() => undefined);
        authDone = true;
        markReady();
        return;
      }

      setFirebaseUser(fbUser);
      if (authBusyRef.current) {
        authDone = true;
        markReady();
        return;
      }

      setLoading(true);
      try {
        const resolved = await resolveAuthUser(fbUser);
        if (!active || authBusyRef.current) return;
        if (resolved.status === 'ACTIVE') {
          if (resolved.user) {
            setSystemInitialized(true);
            setSessionUser(resolved.user);
            setLocale(resolved.user.preferredLocale === 'ar' ? 'ar' : 'en');
            setAuthState('SIGNED_OUT');
            await loadBootstrapFor(resolved.user);
          } else {
            setSessionUser(null);
            setData(null);
            setLoading(false);
            setAuthState('UNLINKED');
          }
        } else if (resolved.status === 'UNLINKED') {
          const pub = await getPublicAppStatus().catch(() => ({
            initialized: false,
            registrationEnabled: true,
            adminUid: null,
          }));
          if (!pub.initialized) {
            await signOut(auth).catch(() => {});
            if (!active) return;
            setSystemInitialized(false);
            setFirebaseUser(null);
            setSessionUser(null);
            setData(null);
            setLoading(false);
            setAuthState('SIGNED_OUT');
          } else if (pub.adminUid && pub.adminUid === fbUser.uid) {
            const seeded = await isWorkspaceMetaSeeded().catch(() => false);
            if (!active) return;
            if (seeded) {
              await signOut(auth).catch(() => {});
              if (!active) return;
              setSystemInitialized(true);
              setRegistrationEnabled(pub.registrationEnabled);
              setFirebaseUser(null);
              setSessionUser(null);
              setData(null);
              setLoading(false);
              setAuthError('Session expired after credential update. Please sign in with your username and password.');
              setAuthState('SIGNED_OUT');
            } else {
              setSystemInitialized(false);
              setRegistrationEnabled(pub.registrationEnabled);
              setSessionUser(null);
              setData(null);
              setLoading(false);
              setAuthState('SIGNED_OUT');
            }
          } else {
            setSessionUser(resolved.user);
            setData(null);
            setLoading(false);
            setAuthState('UNLINKED');
          }
        } else {
          setSessionUser(resolved.user);
          setData(null);
          setLoading(false);
          setAuthState(resolved.status);
        }
      } catch (err) {
        if (!active || authBusyRef.current) return;
        setSessionUser(null);
        setData(null);
        setLoading(false);
        setAuthError(
          err instanceof Error ? err.message : 'Unable to verify account in Firestore.'
        );
        setAuthState('UNLINKED');
      } finally {
        authDone = true;
        markReady();
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleInitialized = useCallback(
    async (adminUser: UserRecord) => {
      if (auth.currentUser) {
        setFirebaseUser(auth.currentUser);
      }
      setSystemInitialized(true);
      setSessionUser(adminUser);
      setAuthState('SIGNED_OUT');
      setAuthError(null);
      setLoading(true);
      await loadBootstrapFor(adminUser);
    },
    [loadBootstrapFor]
  );

  const handleRegistered = (user: UserRecord) => {
    setSystemInitialized(true);
    setSessionUser(user);
    setAuthState('PENDING_APPROVAL');
    setAuthError(null);
  };

  const handleLogout = async () => {
    await signOut(auth);
  };

  const handleToggleLocale = async () => {
    const nextLocale: AppLocale = locale === 'en' ? 'ar' : 'en';
    setLocale(nextLocale);
    if (firebaseUser && sessionUser && sessionUser.status === 'ACTIVE') {
      try {
        await updateMyLocalePref(sessionUser, firebaseUser.uid, nextLocale);
      } catch {
        // Keep local locale toggle smooth even if Firestore update fails
      }
    }
  };

  const handleToggleTelemetry = () => {
    setTelemetryRunning((prev) => !prev);
  };

  const unreadCount = useMemo(
    () => (data?.notifications ?? []).filter((n) => !n.readAt).length,
    [data?.notifications]
  );

  const metrics = useMemo(() => {
    const activeStaff = data?.livePositions.length ?? 0;
    const activeMissions = (data?.missions ?? []).filter((m) =>
      ['APPROVED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS'].includes(m.status)
    ).length;
    const weatherAlerts = (data?.attendance ?? []).filter((a) => a.weather.isSevereAlert).length;
    const pendingApprovals =
      (data?.users ?? []).filter((u) => u.status === 'PENDING_APPROVAL').length +
      (data?.missions ?? []).filter((m) => m.status === 'PENDING_APPROVAL').length;
    return { activeStaff, activeMissions, weatherAlerts, pendingApprovals };
  }, [data]);

  const actor: UserRecord | null = data?.actor ?? sessionUser;
  const categories: WorkerCategoryPolicy[] = data?.categories ?? [];

  const effectivePerms = useMemo(
    () => resolveEffectivePermissions(actor, data?.roles, data?.permissions),
    [actor, data?.roles, data?.permissions]
  );

  const navItems: Array<{ id: NavView; label: string; icon: typeof MapIcon; badge?: number }> = useMemo(() => {
    const all: Array<{ id: NavView; label: string; icon: typeof MapIcon; badge?: number }> = [
      { id: 'dashboard', label: copy.navDashboard, icon: LayoutDashboard },
      { id: 'map', label: copy.navLiveMap, icon: MapIcon },
      { id: 'checkin', label: copy.navCheckIn, icon: MapPinCheck },
      { id: 'missions', label: copy.navMissions, icon: Briefcase },
      { id: 'missionsRegistered', label: copy.navMissionsRegistered, icon: TableProperties },
      { id: 'attendance', label: copy.navAttendance, icon: ClipboardList },
      { id: 'team', label: copy.navTeam, icon: Users },
      { id: 'admin', label: copy.navAdmin, icon: Settings2 },
      { id: 'audit', label: copy.navAudit, icon: ShieldCheck, badge: unreadCount },
      { id: 'blueprint', label: copy.navBlueprint, icon: Code2 },
      { id: 'settings', label: copy.navSettings, icon: SlidersHorizontal },
      { id: 'about', label: copy.navAbout, icon: Info },
    ];
    if (!actor || actor.status !== 'ACTIVE') return all;
    return all.filter((item) => canAccessNavView(item.id, actor, effectivePerms));
  }, [actor, effectivePerms, copy, unreadCount]);

  useEffect(() => {
    if (!actor || actor.status !== 'ACTIVE') return;
    if (!canAccessNavView(activeView, actor, effectivePerms)) {
      setActiveView(getDefaultNavView(actor, effectivePerms));
    }
  }, [actor, activeView, effectivePerms]);

  const currentNavLabel = navItems.find((n) => n.id === activeView)?.label ?? copy.brand;
  const canCreateMission = hasPermission(effectivePerms, 'MISSIONS_CREATE');
  const canRecordAttendance = hasPermission(effectivePerms, 'ATTENDANCE_RECORD');

  const handleSyncOfflineQueue = useCallback(async () => {
    if (!firebaseUser || !actor || actor.status !== 'ACTIVE' || !data || syncingOfflineQueue) {
      return;
    }
    setSyncingOfflineQueue(true);
    try {
      const summary = await flushOfflineAttendanceQueue({
        authUid: firebaseUser.uid,
        actor,
        users: data.users,
        existingAttendance: data.attendance,
      });
      if (summary.synced > 0) {
        await refreshAttendanceOnly();
      }
    } finally {
      setSyncingOfflineQueue(false);
    }
  }, [firebaseUser, actor, data, syncingOfflineQueue, refreshAttendanceOnly]);

  useEffect(() => {
    if (!firebaseUser || !actor || actor.status !== 'ACTIVE' || !data) return;
    const onOnline = () => {
      void handleSyncOfflineQueue();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [firebaseUser, actor, data, handleSyncOfflineQueue]);

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8FA]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-[#0F4C81]" />
      </div>
    );
  }

  if (!firebaseUser || !sessionUser || sessionUser.status !== 'ACTIVE' || authState !== 'SIGNED_OUT') {
    return (
      <>
        <AuthScreen
          locale={locale}
          branding={branding}
          onToggleLocale={handleToggleLocale}
          systemInitialized={systemInitialized}
          registrationEnabled={registrationEnabled}
          firebaseUser={firebaseUser}
          authState={authState}
          profile={sessionUser}
          authError={authError}
          onAuthBusyChange={(busy) => {
            authBusyRef.current = busy;
          }}
          onInitialized={handleInitialized}
          onRegistered={handleRegistered}
        />
        <OfflineIndicator locale={locale} />
      </>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#F6F8FA] text-[#0F172A]">
      {/* Mobile Sidebar Overlay */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/35 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 start-0 z-50 flex w-[252px] flex-col border-e border-slate-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileNavOpen
            ? 'translate-x-0'
            : locale === 'ar'
            ? 'translate-x-full'
            : '-translate-x-full'
        }`}
      >
        <div className="flex min-h-14 items-center justify-between gap-2 border-b border-slate-200 px-4 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {branding.logoDataUrl ? (
              <img
                src={branding.logoDataUrl}
                alt={brandName}
                className="h-8 w-8 shrink-0 rounded-lg object-contain"
              />
            ) : (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0F4C81] text-xs font-bold text-white">
                {(brandName || 'F').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <span className="block truncate text-sm font-bold tracking-tight text-slate-900">
                {brandName}
              </span>
              {brandSlogan && (
                <span className="block truncate text-[10px] text-slate-500">
                  {brandSlogan}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-start text-sm transition-colors ${
                  active
                    ? 'bg-[#EDF4FA] font-semibold text-[#0F4C81]'
                    : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge && item.badge > 0 ? (
                  <span className="font-mono text-[11px] font-semibold text-[#B91C1C] tabular-nums">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Signed-In User & Session Controls */}
        <div className="space-y-3 border-t border-slate-200 p-4">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-900">
              {locale === 'ar' ? sessionUser.fullNameAr : sessionUser.fullNameEn}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
              @{sessionUser.username} · {getRoleLabel(sessionUser.role, locale, data?.roles)}
            </div>
          </div>

          <PWAInstallButton locale={locale} />

          <button
            type="button"
            onClick={handleToggleLocale}
            className="flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50"
          >
            <span className="flex items-center gap-1.5">
              <Languages className="h-3.5 w-3.5 text-[#0F4C81]" />
              {copy.language}
            </span>
            <span className="font-semibold text-[#0F4C81]">
              {locale === 'en' ? copy.arabic : copy.english}
            </span>
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-[#B91C1C] transition-colors hover:bg-red-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            {locale === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb + 1 primary action */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="whitespace-nowrap font-semibold text-slate-900">
                {currentNavLabel}
              </span>
              {actor && (
                <>
                  <span className="text-slate-300" aria-hidden="true">/</span>
                  <span className="truncate text-xs text-slate-500">
                    {getRoleLabel(actor.role, locale, data?.roles)}
                  </span>
                </>
              )}
            </div>
          </div>

          {(activeView === 'missions' ? canCreateMission : canRecordAttendance) && (
            <button
              type="button"
              onClick={() => {
                if (activeView === 'missions') {
                  setShowCreateMissionModal(true);
                } else {
                  setActiveView('checkin');
                }
              }}
              className="shrink-0 whitespace-nowrap rounded-lg bg-[#0F4C81] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63]"
            >
              {activeView === 'missions' ? copy.newMission : copy.quickCheckIn}
            </button>
          )}
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 space-y-5 p-5">
          {/* Flat single-row KPI strip (only on operational sub-views; dashboard renders its own analytics) */}
          {activeView !== 'blueprint' && activeView !== 'dashboard' && activeView !== 'settings' && activeView !== 'about' && (
            <div className="grid grid-cols-2 divide-x divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white rtl:divide-x-reverse lg:grid-cols-4">
              <div className="px-5 py-3.5">
                <div className="text-xs text-slate-500">{copy.activeFieldStaff}</div>
                <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {metrics.activeStaff}
                </div>
              </div>
              <div className="px-5 py-3.5">
                <div className="text-xs text-slate-500">{copy.activeMissions}</div>
                <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {metrics.activeMissions}
                </div>
              </div>
              <div className="px-5 py-3.5">
                <div className="text-xs text-slate-500">{copy.severeWeatherAlerts}</div>
                <div
                  className={`mt-1 text-2xl font-semibold tracking-tight tabular-nums ${
                    metrics.weatherAlerts > 0 ? 'text-[#B91C1C]' : 'text-slate-900'
                  }`}
                >
                  {metrics.weatherAlerts}
                </div>
              </div>
              <div className="px-5 py-3.5">
                <div className="text-xs text-slate-500">{copy.pendingApprovals}</div>
                <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {metrics.pendingApprovals}
                </div>
              </div>
            </div>
          )}

          {loading ? (
            <div className="h-[460px] animate-pulse rounded-xl border border-slate-200 bg-white" />
          ) : loadError || !data || !actor ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-[#B91C1C]">
              {loadError ?? 'Unable to initialize workspace.'}
            </div>
          ) : (
            <>
              {activeView === 'dashboard' && (
                <ExecutiveDashboardView
                  locale={locale}
                  users={data.users}
                  departments={data.departments}
                  branches={data.branches}
                  categories={categories}
                  shiftSchedules={data.shiftSchedules}
                  missions={data.missions}
                  attendance={data.attendance}
                  livePositions={data.livePositions}
                  telemetryRunning={telemetryRunning && pageVisible}
                  onToggleTelemetry={handleToggleTelemetry}
                  onNavigate={(view) => setActiveView(view)}
                />
              )}

              {activeView === 'map' && (
                <LiveMapView
                  locale={locale}
                  actor={actor}
                  categories={categories}
                  users={data.users}
                  missions={data.missions}
                  attendance={data.attendance}
                  livePositions={data.livePositions}
                  wsConnected={telemetryRunning && pageVisible}
                  telemetryRunning={telemetryRunning}
                  onToggleTelemetry={handleToggleTelemetry}
                />
              )}

              {activeView === 'checkin' && (
                <CheckInWeatherView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                  users={data.users}
                  categories={categories}
                  shiftSchedules={data.shiftSchedules}
                  missions={data.missions}
                  attendance={data.attendance}
                  sites={sites}
                  onRefresh={refreshAttendanceOnly}
                  onOpenSettings={() => setActiveView('settings')}
                />
              )}

              {activeView === 'missions' && (
                <MissionsView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                  users={data.users}
                  categories={categories}
                  branches={data.branches}
                  missions={data.missions}
                  sites={sites}
                  onRefresh={telemetryRunning ? () => undefined : loadBootstrap}
                  showCreateModal={showCreateMissionModal}
                  setShowCreateModal={setShowCreateMissionModal}
                />
              )}

              {activeView === 'missionsRegistered' && (
                <MissionsRegisteredView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                  missions={data.missions}
                  users={data.users}
                  categories={categories}
                  livePositions={data.livePositions}
                  onMissionsUpdated={(nextMissions) =>
                    setData((prev) => (prev ? { ...prev, missions: nextMissions } : prev))
                  }
                />
              )}

              {activeView === 'attendance' && (
                <AttendanceLedgerView
                  locale={locale}
                  actor={{ id: actor.id, role: actor.role }}
                  users={data.users}
                  categories={categories}
                  attendance={data.attendance}
                />
              )}

              {activeView === 'team' && (
                <TeamPoliciesView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                  users={data.users}
                  categories={categories}
                  onRefresh={loadBootstrap}
                />
              )}

              {activeView === 'admin' && (
                <AdminSectionView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                  users={data.users}
                  roles={data.roles}
                  permissions={data.permissions}
                  categories={categories}
                  branches={data.branches}
                  departments={data.departments}
                  jobTitles={data.jobTitles}
                  shiftSchedules={data.shiftSchedules}
                  branding={branding}
                  onBrandingChange={setBranding}
                  registrationEnabled={data.registrationEnabled}
                  onRefresh={loadBootstrap}
                  onSyncDirectory={handleSyncDirectory}
                  syncingDirectory={syncingDirectory}
                  lastSyncedAt={lastSyncedAt}
                />
              )}

              {activeView === 'audit' && (
                <AuditSecurityView
                  locale={locale}
                  actor={actor}
                  auditLogs={data.auditLogs}
                  notifications={data.notifications}
                  onRefresh={telemetryRunning ? () => undefined : loadBootstrap}
                />
              )}

              {activeView === 'blueprint' && (
                <BlueprintApiView locale={locale} actor={actor} />
              )}

              {activeView === 'settings' && (
                <UserSettingsView
                  locale={locale}
                  actor={actor}
                  roles={data.roles}
                  onToggleLocale={handleToggleLocale}
                  onNavigate={(view) => setActiveView(view)}
                />
              )}

              {activeView === 'about' && (
                <AboutView
                  locale={locale}
                  authUid={firebaseUser.uid}
                  actor={actor}
                />
              )}
            </>
          )}
        </main>
      </div>
      <OfflineIndicator
        locale={locale}
        syncing={syncingOfflineQueue}
        onSyncNow={handleSyncOfflineQueue}
      />
    </div>
  );
}
