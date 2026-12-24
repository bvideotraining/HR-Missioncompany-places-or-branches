import { useEffect, useState } from 'react';
import { signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Languages,
  Lock,
  LogIn,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { auth } from '../firebase';
import {
  bootstrapSuperAdminWithPassword,
  registerWithUsernameAndPassword,
  requestUsernamePasswordReset,
  signInWithUsernameAndPassword,
} from '../firestoreRepo';
import type { AppBrandingConfig, AppLocale, UserRecord, WorkerCategoryCode } from '../types';
import { getBrandDisplayName, getBrandSlogan } from '../branding';
import { t } from '../i18n';

export type AuthScreenGateState =
  | 'SIGNED_OUT'
  | 'PENDING_APPROVAL'
  | 'SUSPENDED'
  | 'ARCHIVED'
  | 'UNLINKED';

type AuthTab = 'login' | 'register' | 'forgot' | 'setup';

interface AuthScreenProps {
  locale: AppLocale;
  branding: AppBrandingConfig;
  onToggleLocale: () => void;
  systemInitialized: boolean;
  registrationEnabled: boolean;
  firebaseUser: FirebaseUser | null;
  authState: AuthScreenGateState;
  profile: UserRecord | null;
  authError: string | null;
  onAuthBusyChange?: (busy: boolean) => void;
  onInitialized: (adminUser: UserRecord) => void | Promise<void>;
  onRegistered: (user: UserRecord) => void;
}

export function AuthScreen({
  locale,
  branding,
  onToggleLocale,
  systemInitialized,
  registrationEnabled,
  firebaseUser,
  authState,
  profile,
  authError,
  onAuthBusyChange,
  onInitialized,
  onRegistered,
}: AuthScreenProps) {
  const copy = t(locale);
  const brandName = getBrandDisplayName(branding, locale);
  const brandSlogan = getBrandSlogan(branding, locale);
  const [tab, setTab] = useState<AuthTab>(systemInitialized ? 'login' : 'setup');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [resetSuccessMsg, setResetSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (systemInitialized && tab === 'setup') {
      setTab('login');
    }
  }, [systemInitialized, tab]);

  useEffect(() => {
    if (!registrationEnabled && tab === 'register') {
      setTab('login');
    }
  }, [registrationEnabled, tab]);

  // First-Run Super Admin setup form
  const [bootUsername, setBootUsername] = useState('tarek.admin');
  const [bootPassword, setBootPassword] = useState('');
  const [showBootPassword, setShowBootPassword] = useState(false);
  const [bootFullNameEn, setBootFullNameEn] = useState('Tarek El-Menshawy');
  const [bootFullNameAr, setBootFullNameAr] = useState('طارق المنشاوي');
  const [bootEmail, setBootEmail] = useState('hr.mecgegypt@gmail.com');
  const [bootMobile, setBootMobile] = useState('+201001112233');

  // Login form
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Register form
  const [regFullNameEn, setRegFullNameEn] = useState('');
  const [regFullNameAr, setRegFullNameAr] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regMobile, setRegMobile] = useState('+2010');
  const [regEmail, setRegEmail] = useState('');
  const [regEmployeeCode, setRegEmployeeCode] = useState('');
  const [regWorkerCategory, setRegWorkerCategory] = useState<WorkerCategoryCode>('WHITE_COLLAR');

  // Forgot password form
  const [forgotUsername, setForgotUsername] = useState('');
  const [forgotNote, setForgotNote] = useState('');

  const switchTab = (next: AuthTab) => {
    if (next === 'register' && !registrationEnabled) {
      return;
    }
    setTab(next);
    setLocalError(null);
    setResetSuccessMsg(null);
  };

  const handleSignOut = async () => {
    setLocalError(null);
    await signOut(auth);
  };

  const handleBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (bootPassword.length < 8) {
      setLocalError(
        locale === 'ar'
          ? 'كلمة المرور يجب أن لا تقل عن 8 أحرف.'
          : 'Password must be at least 8 characters.'
      );
      return;
    }
    if (!/^\+[1-9][0-9]{7,14}$/.test(bootMobile.trim())) {
      setLocalError(
        locale === 'ar'
          ? 'رقم الجوال يجب أن يكون بالصيغة الدولية الكاملة (مثال: +201001112233).'
          : 'Mobile number must be valid E.164 format (e.g. +201001112233).'
      );
      return;
    }

    setSubmitting(true);
    onAuthBusyChange?.(true);
    try {
      const adminUser = await bootstrapSuperAdminWithPassword({
        username: bootUsername,
        password: bootPassword,
        fullNameEn: bootFullNameEn,
        fullNameAr: bootFullNameAr,
        email: bootEmail,
        mobileNumber: bootMobile,
        preferredLocale: locale,
      });
      await onInitialized(adminUser);
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر تهيئة حساب المشرف العام.'
            : 'Failed to initialize Super Admin account.'
      );
    } finally {
      onAuthBusyChange?.(false);
      setSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!systemInitialized) {
      setLocalError(
        locale === 'ar'
          ? 'يرجى إتمام إعداد المشرف العام أولاً لتفعيل تسجيل الدخول.'
          : 'Please complete the initial Super Admin setup first before signing in.'
      );
      return;
    }
    if (!loginUsername.trim() || !loginPassword) {
      setLocalError(
        locale === 'ar'
          ? 'يرجى إدخال اسم المستخدم وكلمة المرور.'
          : 'Please enter both username and password.'
      );
      return;
    }
    setSubmitting(true);
    try {
      await signInWithUsernameAndPassword(loginUsername, loginPassword);
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'اسم المستخدم أو كلمة المرور غير صحيحة.'
            : 'Invalid username or password.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!systemInitialized) {
      setLocalError(
        locale === 'ar'
          ? 'يرجى إتمام إعداد المشرف العام أولاً قبل تسجيل الموظفين.'
          : 'Please complete initial Super Admin setup before employee registration.'
      );
      return;
    }
    if (!registrationEnabled) {
      setLocalError(
        locale === 'ar'
          ? 'التسجيل الذاتي معطّل حالياً من قبل المشرف العام.'
          : 'Employee self-registration is currently disabled by the Super Admin.'
      );
      return;
    }
    if (regPassword.length < 8) {
      setLocalError(
        locale === 'ar'
          ? 'كلمة المرور يجب أن لا تقل عن 8 أحرف.'
          : 'Password must be at least 8 characters.'
      );
      return;
    }
    if (!/^\+[1-9][0-9]{7,14}$/.test(regMobile.trim())) {
      setLocalError(
        locale === 'ar'
          ? 'رقم الجوال يجب أن يكون بالصيغة الدولية الكاملة (مثال: +201012345678).'
          : 'Mobile number must be valid E.164 format (e.g. +201012345678).'
      );
      return;
    }
    setSubmitting(true);
    onAuthBusyChange?.(true);
    try {
      const created = await registerWithUsernameAndPassword({
        fullNameEn: regFullNameEn,
        fullNameAr: regFullNameAr,
        username: regUsername,
        password: regPassword,
        mobileNumber: regMobile,
        email: regEmail,
        employeeCode: regEmployeeCode || undefined,
        workerCategory: regWorkerCategory,
        preferredLocale: locale,
      });
      onRegistered(created);
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر إرسال طلب التسجيل.'
            : 'Failed to submit registration.'
      );
    } finally {
      onAuthBusyChange?.(false);
      setSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setResetSuccessMsg(null);
    if (!forgotUsername.trim()) {
      setLocalError(
        locale === 'ar'
          ? 'يرجى إدخال اسم المستخدم.'
          : 'Please enter your username.'
      );
      return;
    }
    setSubmitting(true);
    try {
      await requestUsernamePasswordReset(forgotUsername, forgotNote);
      setResetSuccessMsg(
        locale === 'ar'
          ? 'تم إرسال طلب إعادة تعيين كلمة المرور إلى المشرف العام. يرجى التواصل مع الإدارة لاستلام كلمة المرور الجديدة.'
          : 'If the username exists, a password reset request has been sent to the Super Admin.'
      );
      setForgotNote('');
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : locale === 'ar'
            ? 'تعذر إرسال طلب إعادة التعيين.'
            : 'Failed to submit password reset request.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = localError || authError;
  const showHomeScreen = authState === 'SIGNED_OUT';

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F6F8FA] p-4 text-[#0F172A]">
      <div className="mb-4 flex w-full max-w-md items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {branding.logoDataUrl ? (
            <img
              src={branding.logoDataUrl}
              alt={brandName}
              className="h-9 w-9 shrink-0 rounded-lg object-contain"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0F4C81] text-sm font-bold text-white">
              {(brandName || 'F').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <span className="block truncate text-lg font-bold tracking-tight text-slate-900">
              {brandName}
            </span>
            {brandSlogan && (
              <p className="truncate text-[11px] text-slate-500">
                {brandSlogan}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleLocale}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
        >
          <Languages className="h-3.5 w-3.5 text-[#0F4C81]" />
          {locale === 'en' ? copy.arabic : copy.english}
        </button>
      </div>

      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        {displayError && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
            {displayError}
          </div>
        )}

        {/* HOME SCREEN: SIGN IN OR REGISTER (PLUS ADMIN SETUP WHEN UNINITIALIZED) */}
        {showHomeScreen && (
          <div className="space-y-5">
            {/* Primary Home Options: Sign In vs Register */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => switchTab('login')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-colors ${
                  tab === 'login' || tab === 'forgot'
                    ? 'border-[#0F4C81] bg-[#0F4C81] text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <LogIn className="h-4 w-4 shrink-0" />
                <span>{locale === 'ar' ? 'تسجيل الدخول' : 'Sign In'}</span>
              </button>

              {registrationEnabled ? (
                <button
                  type="button"
                  onClick={() => switchTab('register')}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-colors ${
                    tab === 'register'
                      ? 'border-[#0F4C81] bg-[#0F4C81] text-white'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <UserPlus className="h-4 w-4 shrink-0" />
                  <span>{locale === 'ar' ? 'تسجيل جديد' : 'Register'}</span>
                </button>
              ) : (
                <div
                  title={
                    locale === 'ar'
                      ? 'التسجيل الذاتي معطّل من الإدارة'
                      : 'Self-registration is disabled by Super Admin'
                  }
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-400"
                >
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>{locale === 'ar' ? 'التسجيل معطّل' : 'Registration Off'}</span>
                </div>
              )}
            </div>

            {!registrationEnabled && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
                {locale === 'ar'
                  ? 'التسجيل الذاتي للموظفين معطّل حالياً من إعدادات الإدارة. يتم إنشاء الحسابات الجديدة بواسطة المشرف العام.'
                  : 'Employee self-registration is currently disabled. New user accounts are created directly by the Super Admin.'}
              </div>
            )}

            {!systemInitialized && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                <span>
                  {locale === 'ar'
                    ? 'لم يتم تهيئة حساب المشرف العام بعد.'
                    : 'Workspace requires initial Super Admin setup.'}
                </span>
                {tab !== 'setup' && (
                  <button
                    type="button"
                    onClick={() => switchTab('setup')}
                    className="shrink-0 font-semibold text-[#0F4C81] underline"
                  >
                    {locale === 'ar' ? 'إعداد الآن' : 'Setup now'}
                  </button>
                )}
              </div>
            )}

            {/* VIEW: INITIAL SUPER ADMIN SETUP */}
            {!systemInitialized && tab === 'setup' && (
              <form onSubmit={handleBootstrapSubmit} className="space-y-4">
                <div>
                  <h1 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                    <ShieldCheck className="h-4 w-4 text-[#0F4C81]" />
                    {locale === 'ar' ? 'إعداد المشرف العام (أول تشغيل)' : 'Initial Super Admin Setup'}
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    {locale === 'ar'
                      ? 'أنشئ اسم المستخدم وكلمة المرور لحساب المشرف العام لبدء استخدام النظام وحفظ البيانات في قاعدة البيانات.'
                      : 'Create the Super Admin username and password to initialize the database and enter the workspace.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'اسم المستخدم' : 'Admin Username'}
                    </label>
                    <input
                      required
                      dir="ltr"
                      autoComplete="username"
                      value={bootUsername}
                      onChange={(e) => setBootUsername(e.target.value)}
                      placeholder="tarek.admin"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'كلمة المرور' : 'Password'}
                    </label>
                    <div className="relative">
                      <input
                        required
                        minLength={8}
                        dir="ltr"
                        type={showBootPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={bootPassword}
                        onChange={(e) => setBootPassword(e.target.value)}
                        placeholder="Min 8 chars"
                        className="w-full rounded-lg border border-slate-300 py-2 pe-9 ps-3 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowBootPassword((v) => !v)}
                        className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                        aria-label={showBootPassword ? 'Hide password' : 'Show password'}
                      >
                        {showBootPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Full Name (EN)</label>
                    <input
                      required
                      value={bootFullNameEn}
                      onChange={(e) => setBootFullNameEn(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">الاسم الكامل (AR)</label>
                    <input
                      dir="rtl"
                      value={bootFullNameAr}
                      onChange={(e) => setBootFullNameAr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                    <input
                      type="email"
                      dir="ltr"
                      value={bootEmail}
                      onChange={(e) => setBootEmail(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'الجوال (E.164)' : 'Mobile (E.164)'}
                    </label>
                    <input
                      required
                      dir="ltr"
                      value={bootMobile}
                      onChange={(e) => setBootMobile(e.target.value)}
                      placeholder="+201001112233"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-[#0F4C81] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-60"
                >
                  {submitting
                    ? locale === 'ar'
                      ? 'جاري إعداد النظام...'
                      : 'Initializing Workspace...'
                    : locale === 'ar'
                      ? 'إنشاء المشرف العام وبدء التشغيل'
                      : 'Initialize Super Admin & Enter'}
                </button>
              </form>
            )}

            {/* VIEW: SIGN IN */}
            {tab === 'login' && (
              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div>
                  <h1 className="text-base font-semibold text-slate-900">
                    {locale === 'ar' ? 'تسجيل الدخول' : 'Sign In'}
                  </h1>
                  <p className="mt-1 text-xs text-slate-500">
                    {locale === 'ar'
                      ? 'أدخل اسم المستخدم وكلمة المرور المسجلين في قاعدة البيانات.'
                      : 'Sign in with your registered username and password.'}
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {locale === 'ar' ? 'اسم المستخدم' : 'Username'}
                  </label>
                  <input
                    required
                    dir="ltr"
                    autoComplete="username"
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    placeholder="first.last"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'كلمة المرور' : 'Password'}
                    </label>
                    <button
                      type="button"
                      onClick={() => switchTab('forgot')}
                      className="text-[11px] font-medium text-[#0F4C81] hover:underline"
                    >
                      {locale === 'ar' ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      required
                      dir="ltr"
                      type={showLoginPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 py-2 pe-9 ps-3 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPassword((v) => !v)}
                      className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                      aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                    >
                      {showLoginPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-[#0F4C81] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-60"
                >
                  {submitting
                    ? locale === 'ar'
                      ? 'جاري التحقق...'
                      : 'Signing in...'
                    : locale === 'ar'
                      ? 'تسجيل الدخول'
                      : 'Sign In'}
                </button>
              </form>
            )}

            {/* VIEW: REGISTER */}
            {tab === 'register' && registrationEnabled && (
              <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
                <div>
                  <h1 className="text-base font-semibold text-slate-900">
                    {locale === 'ar' ? 'تسجيل حساب موظف' : 'Employee Registration'}
                  </h1>
                  <p className="mt-1 text-xs text-slate-500">
                    {locale === 'ar'
                      ? 'يتطلب الدخول موافقة المدير المباشر أو المشرف العام بعد التسجيل.'
                      : 'Access requires approval from your Direct Manager or Super Admin after registration.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Full Name (EN)</label>
                    <input
                      required
                      value={regFullNameEn}
                      onChange={(e) => setRegFullNameEn(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">الاسم الكامل (AR)</label>
                    <input
                      dir="rtl"
                      value={regFullNameAr}
                      onChange={(e) => setRegFullNameAr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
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
                      autoComplete="username"
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      placeholder="first.last"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'كلمة المرور' : 'Password'}
                    </label>
                    <div className="relative">
                      <input
                        required
                        minLength={8}
                        dir="ltr"
                        type={showRegPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Min 8 chars"
                        className="w-full rounded-lg border border-slate-300 py-2 pe-9 ps-3 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPassword((v) => !v)}
                        className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                        aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                      >
                        {showRegPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'الجوال (E.164)' : 'Mobile (E.164)'}
                    </label>
                    <input
                      required
                      dir="ltr"
                      value={regMobile}
                      onChange={(e) => setRegMobile(e.target.value)}
                      placeholder="+201012345678"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                    <input
                      type="email"
                      dir="ltr"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="name@mecg.eg"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'كود الموظف (اختياري)' : 'Employee Code (optional)'}
                    </label>
                    <input
                      dir="ltr"
                      value={regEmployeeCode}
                      onChange={(e) => setRegEmployeeCode(e.target.value)}
                      placeholder="EMP-2050"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#0F4C81] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      {locale === 'ar' ? 'الفئة الميدانية' : 'Worker Category'}
                    </label>
                    <select
                      value={regWorkerCategory}
                      onChange={(e) => setRegWorkerCategory(e.target.value as WorkerCategoryCode)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                    >
                      <option value="WHITE_COLLAR">{locale === 'ar' ? 'موظف إداري بالخارج' : 'White-Collar Staff'}</option>
                      <option value="DRIVER">{locale === 'ar' ? 'سائق' : 'Driver'}</option>
                      <option value="ADMIN_REP">{locale === 'ar' ? 'مندوب إداري' : 'Admin Representative'}</option>
                      <option value="PROCUREMENT">{locale === 'ar' ? 'مشتريات' : 'Procurement'}</option>
                      <option value="FIELD_LABOR">{locale === 'ar' ? 'عامل ميداني' : 'Field Worker'}</option>
                    </select>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-[#0F4C81] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-60"
                >
                  {submitting
                    ? locale === 'ar'
                      ? 'جاري إرسال الطلب...'
                      : 'Submitting...'
                    : locale === 'ar'
                      ? 'تسجيل وطلب الاعتماد'
                      : 'Register & Request Approval'}
                </button>
              </form>
            )}

            {/* VIEW: FORGOT PASSWORD */}
            {tab === 'forgot' && (
              <form onSubmit={handleForgotSubmit} className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h1 className="flex items-center gap-1.5 text-base font-semibold text-slate-900">
                      <KeyRound className="h-4 w-4 text-[#0F4C81]" />
                      {locale === 'ar' ? 'نسيت كلمة المرور' : 'Forgot Password'}
                    </h1>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      {locale === 'ar'
                        ? 'أدخل اسم المستخدم لإرسال طلب إلى المشرف العام لتعيين كلمة مرور جديدة لك.'
                        : 'Enter your username to submit a reset request so an administrator can issue a new password.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchTab('login')}
                    className="shrink-0 text-xs font-medium text-[#0F4C81] hover:underline"
                  >
                    {locale === 'ar' ? 'العودة للدخول' : 'Back'}
                  </button>
                </div>

                {resetSuccessMsg && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{resetSuccessMsg}</span>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {locale === 'ar' ? 'اسم المستخدم' : 'Username'}
                  </label>
                  <input
                    required
                    dir="ltr"
                    value={forgotUsername}
                    onChange={(e) => setForgotUsername(e.target.value)}
                    placeholder="first.last"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {locale === 'ar' ? 'ملاحظة للإدارة (اختياري)' : 'Note for Admin (optional)'}
                  </label>
                  <input
                    value={forgotNote}
                    onChange={(e) => setForgotNote(e.target.value)}
                    placeholder={locale === 'ar' ? 'رقم الجوال أو القسم للتأكيد' : 'Department or contact note'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-[#0F4C81] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-60"
                >
                  {submitting
                    ? locale === 'ar'
                      ? 'جاري الإرسال...'
                      : 'Sending...'
                    : locale === 'ar'
                      ? 'إرسال طلب إعادة التعيين'
                      : 'Submit Reset Request'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* PENDING APPROVAL */}
        {authState === 'PENDING_APPROVAL' && (
          <div className="space-y-4 text-center">
            <Clock className="mx-auto h-9 w-9 text-amber-600" />
            <h1 className="text-base font-semibold text-slate-900">
              {locale === 'ar' ? 'بانتظار اعتماد الحساب' : 'Awaiting Approval'}
            </h1>
            <p className="text-xs leading-relaxed text-slate-600">
              {locale === 'ar'
                ? `تم تسجيل حسابك (@${profile?.username ?? ''}) بنجاح وهو بانتظار اعتماد المدير المباشر أو المشرف العام.`
                : `Your account (@${profile?.username ?? ''}) is pending approval by your Direct Manager or Super Admin.`}
            </p>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
            </button>
          </div>
        )}

        {/* SUSPENDED / ARCHIVED / UNLINKED */}
        {(authState === 'SUSPENDED' || authState === 'ARCHIVED' || authState === 'UNLINKED') && (
          <div className="space-y-4 text-center">
            <ShieldAlert className="mx-auto h-9 w-9 text-[#B91C1C]" />
            <h1 className="text-base font-semibold text-slate-900">
              {authState === 'UNLINKED'
                ? locale === 'ar'
                  ? 'الحساب غير مرتبط'
                  : 'Account Not Linked'
                : locale === 'ar'
                  ? 'الحساب موقوف'
                  : 'Account Unavailable'}
            </h1>
            <p className="text-xs leading-relaxed text-slate-600">
              {authState === 'UNLINKED'
                ? locale === 'ar'
                  ? 'تعذر العثور على ملف المستخدم المرتبط بهذا الحساب في قاعدة البيانات. يرجى تسجيل الخروج والتواصل مع الإدارة.'
                  : 'No active user profile was found for these credentials. Please sign out and contact administration.'
                : locale === 'ar'
                  ? 'تم إيقاف هذا الحساب. يرجى التواصل مع الإدارة.'
                  : 'This account is currently suspended or archived. Please contact administration.'}
            </p>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              {locale === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
