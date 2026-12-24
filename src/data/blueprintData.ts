export interface PermissionMatrixRow {
  capabilityEn: string;
  capabilityAr: string;
  superAdmin: 'ALLOW' | 'SCOPED' | 'DENY';
  directManager: 'ALLOW' | 'SCOPED' | 'DENY';
  employee: 'ALLOW' | 'SCOPED' | 'DENY';
}

export const PERMISSION_MATRIX: PermissionMatrixRow[] = [
  { capabilityEn: 'Approve pending employee accounts', capabilityAr: 'اعتماد حسابات الموظفين المعلقة', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'DENY' },
  { capabilityEn: 'Assign or modify RBAC roles', capabilityAr: 'تعيين أو تعديل أدوار الصلاحيات', superAdmin: 'ALLOW', directManager: 'DENY', employee: 'DENY' },
  { capabilityEn: 'Edit worker category policies', capabilityAr: 'تعديل سياسات فئات العاملين', superAdmin: 'ALLOW', directManager: 'DENY', employee: 'DENY' },
  { capabilityEn: 'Record weather-verified check-in/out', capabilityAr: 'تسجيل حضور/انصراف موثق بالطقس', superAdmin: 'ALLOW', directManager: 'ALLOW', employee: 'ALLOW' },
  { capabilityEn: 'View attendance & weather reports', capabilityAr: 'عرض تقارير الحضور والطقس', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'SCOPED' },
  { capabilityEn: 'Review flagged mock/offline events', capabilityAr: 'مراجعة أحداث المواقع الوهمية والمعلقة', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'DENY' },
  { capabilityEn: 'Create and assign missions', capabilityAr: 'إنشاء وتكليف المهام', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'SCOPED' },
  { capabilityEn: 'Approve, reject, or cancel missions', capabilityAr: 'اعتماد أو رفض أو إلغاء المهام', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'DENY' },
  { capabilityEn: 'Advance execution status (en-route/complete)', capabilityAr: 'تحديث حالة التنفيذ (في الطريق/مكتملة)', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'SCOPED' },
  { capabilityEn: 'Live Google Maps WS stream', capabilityAr: 'بث الخريطة الحية عبر WebSocket', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'DENY' },
  { capabilityEn: 'Inspect historical mission polyline trail', capabilityAr: 'استعراض مسار المهمة التاريخي', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'SCOPED' },
  { capabilityEn: 'Revoke device & biometric key', capabilityAr: 'إلغاء الجهاز ومفتاح البصمة', superAdmin: 'ALLOW', directManager: 'SCOPED', employee: 'SCOPED' },
  { capabilityEn: 'Read immutable audit logs', capabilityAr: 'قراءة سجل التدقيق غير القابل للتعديل', superAdmin: 'ALLOW', directManager: 'DENY', employee: 'DENY' },
];

export interface MasvsControl {
  id: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  titleEn: string;
  titleAr: string;
  detailEn: string;
  detailAr: string;
  snippet: string;
}

export const MASVS_CONTROLS: MasvsControl[] = [
  {
    id: 'MASVS-STORAGE-1',
    severity: 'CRITICAL',
    titleEn: 'StrongBox/Keystore-backed biometric keys',
    titleAr: 'مفاتيح البصمة داخل StrongBox/Keystore',
    detailEn: 'Non-exportable EC P-256 keys invalidated when new biometrics are enrolled.',
    detailAr: 'مفاتيح EC P-256 غير قابلة للتصدير وتُبطل تلقائيًا عند إضافة بصمة جديدة.',
    snippet: 'KeyGenParameterSpec.Builder(alias, PURPOSE_SIGN).setIsStrongBoxBacked(hasStrongBox).setInvalidatedByBiometricEnrollment(true)',
  },
  {
    id: 'MASVS-AUTH-2',
    severity: 'CRITICAL',
    titleEn: 'Zero biometric template egress',
    titleAr: 'منع خروج القوالب الحيوية تمامًا',
    detailEn: 'Only X.509 SPKI public keys are sent to the server; raw fingerprints never leave hardware.',
    detailAr: 'يتم إرسال المفتاح العام SPKI فقط للخادم دون أي بيانات أو صور حيوية.',
    snippet: 'BiometricPrompt.CryptoObject(ecdsaSignature) // BIOMETRIC_STRONG',
  },
  {
    id: 'MASVS-AUTH-1',
    severity: 'CRITICAL',
    titleEn: 'Single-use CSPRNG nonce replay protection',
    titleAr: 'حماية من إعادة التشغيل برمز nonce وحيد الاستخدام',
    detailEn: 'Atomically mark auth_challenges.used_at within a 60s expiry window.',
    detailAr: 'وسم auth_challenges.used_at ذريًا خلال صلاحية 60 ثانية لمنع التكرار.',
    snippet: 'UPDATE auth_challenges SET used_at = NOW() WHERE id = :id AND used_at IS NULL AND expires_at > NOW()',
  },
  {
    id: 'MASVS-CRYPTO-1',
    severity: 'CRITICAL',
    titleEn: 'Argon2id password hashing + dummy timing guard',
    titleAr: 'تشفير كلمات المرور بـ Argon2id مع حماية التوقيت',
    detailEn: '64 MiB RAM, 3 iterations, pepper, plus dummy verification for unknown phone numbers.',
    detailAr: 'ذاكرة 64 ميجابايت، 3 دورات، وفحص وهمي لتوحيد زمن الاستجابة.',
    snippet: 'Argon2id(memoryKb = 65536, iterations = 3, parallelism = 1)',
  },
  {
    id: 'MASVS-AUTH-3',
    severity: 'CRITICAL',
    titleEn: 'Query-level RBAC scoping (IDOR prevention)',
    titleAr: 'تقييد الصلاحيات على مستوى الاستعلام لمنع IDOR',
    detailEn: 'Append manager_id / employee_id predicates to every SQL query beyond route guards.',
    detailAr: 'إضافة شروط manager_id/employee_id لكل استعلام قاعدة بيانات.',
    snippet: 'WHERE (:isAdmin OR u.manager_id = :actorId)',
  },
  {
    id: 'MASVS-RESILIENCE-2',
    severity: 'CRITICAL',
    titleEn: 'Anti-mock location & impossible-travel checks',
    titleAr: 'كشف المواقع الوهمية والانتقال المستحيل',
    detailEn: 'Combines client isMock signal with server-side implied-speed checks (>220 km/h).',
    detailAr: 'يدمج مؤشر isMock من الجهاز مع حساب سرعة الانتقال على الخادم.',
    snippet: 'IF is_mock_location OR implied_speed_kmh > 220 THEN sync_state = FLAGGED',
  },
  {
    id: 'MASVS-CODE-2',
    severity: 'HIGH',
    titleEn: 'Server-authoritative weather & PostGIS ST_DWithin',
    titleAr: 'طقس موثوق من الخادم ونطاق PostGIS جغرافي',
    detailEn: 'Ignores client weather inputs; computes ST_DWithin & UTC timestamp inside DB transaction.',
    detailAr: 'يتجاهل قيم الطقس المرسلة من العميل ويحسب ST_DWithin ووقت UTC داخل الخادم.',
    snippet: 'ST_DWithin(destination, ST_MakePoint(:lng, :lat)::geography, geofence_radius_m)',
  },
  {
    id: 'MASVS-STORAGE-2',
    severity: 'HIGH',
    titleEn: 'Encrypted offline Room queue via SQLCipher',
    titleAr: 'تشفير قائمة انتظار Room عبر SQLCipher',
    detailEn: 'Protects offline check-ins and GPS breadcrumbs at rest until cellular reconnect.',
    detailAr: 'يحمي بيانات الحضور ومسارات GPS المحلية عند انقطاع الشبكة.',
    snippet: 'SupportFactory(keyStoreDerivedPassphrase) // Room.databaseBuilder',
  },
  {
    id: 'MASVS-NETWORK-2',
    severity: 'HIGH',
    titleEn: 'SPKI Certificate Pinning + WSS Header JWT',
    titleAr: 'تثبيت شهادة SPKI وتمرير JWT في ترويسة WSS',
    detailEn: 'Primary + backup SPKI pins prevent MITM; WebSocket tokens never appear in query strings.',
    detailAr: 'دبوس أساسي واحتياطي للشهادة؛ لا يتم تمرير JWT في رابط WebSocket أبدًا.',
    snippet: 'Sec-WebSocket-Protocol: bearer, <JWT>',
  },
];

export const POSTGRES_DDL_SNIPPET = `-- FieldMission PostgreSQL 16 + PostGIS 3.4 Migration (V1__init.sql)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";
CREATE EXTENSION IF NOT EXISTS "citext";

CREATE TYPE user_status AS ENUM ('PENDING_OTP', 'PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'ARCHIVED');
CREATE TYPE role_code AS ENUM ('SUPER_ADMIN', 'DIRECT_MANAGER', 'EMPLOYEE');
CREATE TYPE worker_category_code AS ENUM ('DRIVER', 'ADMIN_REP', 'PROCUREMENT', 'FIELD_LABOR', 'WHITE_COLLAR');
CREATE TYPE attendance_event_type AS ENUM ('CHECK_IN', 'CHECK_OUT');
CREATE TYPE attendance_sync_state AS ENUM ('SYNCED', 'OFFLINE_QUEUED', 'FLAGGED');
CREATE TYPE weather_availability AS ENUM ('AVAILABLE', 'WEATHER_PENDING', 'FALLBACK_CACHED', 'UNAVAILABLE');
CREATE TYPE mission_status AS ENUM (
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'EN_ROUTE',
  'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'REJECTED'
);
CREATE TYPE app_locale AS ENUM ('ar', 'en');

CREATE TABLE worker_categories (
  id SMALLSERIAL PRIMARY KEY,
  code worker_category_code NOT NULL UNIQUE,
  name_ar VARCHAR(100) NOT NULL,
  name_en VARCHAR(100) NOT NULL,
  moving_ping_interval_sec SMALLINT NOT NULL DEFAULT 15 CHECK (moving_ping_interval_sec >= 5),
  stationary_ping_interval_sec SMALLINT NOT NULL DEFAULT 120 CHECK (stationary_ping_interval_sec >= 30),
  require_geofence_checkin BOOLEAN NOT NULL DEFAULT TRUE,
  require_photo_proof BOOLEAN NOT NULL DEFAULT FALSE,
  require_weather_snapshot BOOLEAN NOT NULL DEFAULT TRUE,
  default_geofence_m INT NOT NULL DEFAULT 150 CHECK (default_geofence_m BETWEEN 25 AND 5000)
);

CREATE TABLE weather_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grid_key VARCHAR(32) NOT NULL,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  availability weather_availability NOT NULL DEFAULT 'AVAILABLE',
  provider VARCHAR(40) NOT NULL,
  condition_code VARCHAR(40),
  condition_ar VARCHAR(120),
  condition_en VARCHAR(120),
  temperature_c NUMERIC(5,2),
  feels_like_c NUMERIC(5,2),
  humidity_pct SMALLINT CHECK (humidity_pct BETWEEN 0 AND 100),
  wind_speed_kmh NUMERIC(5,2),
  precipitation_mm NUMERIC(6,2),
  is_severe_alert BOOLEAN NOT NULL DEFAULT FALSE,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_weather_grid_fetched ON weather_snapshots (grid_key, fetched_at DESC);

CREATE TABLE attendance_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id),
  worker_category_id SMALLINT NOT NULL REFERENCES worker_categories(id),
  mission_id UUID REFERENCES missions(id),
  event_type attendance_event_type NOT NULL,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  accuracy_m REAL NOT NULL CHECK (accuracy_m >= 0),
  distance_from_target_m DOUBLE PRECISION,
  within_geofence BOOLEAN,
  weather_snapshot_id UUID REFERENCES weather_snapshots(id),
  captured_at_client TIMESTAMPTZ NOT NULL,
  recorded_at_server TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Cairo',
  is_mock_location BOOLEAN NOT NULL DEFAULT FALSE,
  sync_state attendance_sync_state NOT NULL DEFAULT 'SYNCED',
  photo_object_key TEXT,
  notes TEXT
);
CREATE INDEX idx_attendance_location_gist ON attendance_events USING GIST (location);

CREATE TABLE location_pings (
  id BIGSERIAL,
  user_id UUID NOT NULL,
  mission_id UUID,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  accuracy_m REAL NOT NULL,
  speed_mps REAL,
  bearing_deg REAL,
  battery_pct SMALLINT CHECK (battery_pct BETWEEN 0 AND 100),
  is_mock_location BOOLEAN NOT NULL DEFAULT FALSE,
  captured_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, recorded_at)
) PARTITION BY RANGE (recorded_at);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(100),
  ip_address INET,
  device_id UUID,
  diff_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
REVOKE UPDATE, DELETE ON audit_logs FROM app_runtime_role;`;

export const ANDROID_STRUCTURE_SNIPPET = `com.mecg.fieldmission/
├── app/                     # Jetpack Compose UI Shell, RTL/LTR LocaleProvider, Hilt
│   └── src/main/res/
│       ├── values/strings.xml      # English (LTR)
│       └── values-ar/strings.xml   # Arabic (RTL)
├── core/
│   ├── security/            # StrongBox EC P-256 BiometricPrompt, Tink EncryptedDataStore, FLAG_SECURE
│   ├── network/             # Ktor Client, SPKI CertificatePinner, Accept-Language & Refresh Interceptor
│   ├── database/            # SQLCipher Room offline queue (attendance + GPS breadcrumbs)
│   └── location/            # FusedLocationProvider adaptive ForegroundService + anti-mock checks
├── feature/
│   ├── auth/                # Unifonic OTP Registration, Password + Biometric Challenge Login
│   ├── attendance/          # Weather-verified Check-In / Check-Out + Photo proof capture
│   ├── missions/            # Mission list, creation, state transitions, polyline history
│   └── tracking/            # Google Maps Compose live manager room (clustered category pins)
└── server/                  # Ktor (Netty + Coroutines) + Exposed + Flyway + Redis Pub/Sub

// StrongBox EC P-256 Key Enrollment (zero biometric template egress)
val spec = KeyGenParameterSpec.Builder("fm_bio_ec256_v1", KeyProperties.PURPOSE_SIGN)
    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
    .setDigests(KeyProperties.DIGEST_SHA256)
    .setUserAuthenticationRequired(true)
    .setInvalidatedByBiometricEnrollment(true)
    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    .setIsStrongBoxBacked(packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE))
    .build()`;

export const DOCKER_COMPOSE_SNIPPET = `version: "3.9"
services:
  postgres:
    image: postgis/postgis:16-3.4
    environment:
      POSTGRES_DB: fieldmission
      POSTGRES_USER: fieldmission_app
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    ports: ["5432:5432"]
    volumes: ["pgdata:/var/lib/postgresql/data"]

  redis:
    image: redis:7-alpine
    command: ["redis-server", "--requirepass", "\${REDIS_PASSWORD}"]
    ports: ["6379:6379"]

  api:
    build: ./server
    depends_on: [postgres, redis]
    env_file: .env
    environment:
      DATABASE_URL: jdbc:postgresql://postgres:5432/fieldmission
      REDIS_URL: redis://:\${REDIS_PASSWORD}@redis:6379
      WEATHER_PROVIDER: open_meteo
      WEATHER_CACHE_TTL_SEC: "900"
      TZ: Africa/Cairo
    ports: ["8080:8080"]

volumes:
  pgdata:`;

export const ENV_EXAMPLE_SNIPPET = `# FieldMission Server Environment Variables (never bundle secrets in APK)
POSTGRES_PASSWORD=replace_with_strong_random_secret
REDIS_PASSWORD=replace_with_strong_random_secret
JWT_PRIVATE_KEY_PEM=replace_with_ed25519_or_rsa_private_key_pem
JWT_PUBLIC_KEY_PEM=replace_with_public_key_pem
OTP_PEPPER=replace_with_32byte_hex_pepper
UNIFONIC_APP_SID=replace_with_unifonic_sid
FCM_SERVICE_ACCOUNT_JSON=replace_with_fcm_http_v1_sa_json
WEATHER_PROVIDER=open_meteo
GOOGLE_MAPS_API_KEY_ANDROID=restricted_by_package_and_sha1`;

export interface ApiSpecItem {
  id: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  roles: string;
  summaryEn: string;
  summaryAr: string;
  executable: boolean;
  defaultBody?: Record<string, unknown>;
}

export const LIVE_API_CATALOG: ApiSpecItem[] = [
  {
    id: 'health',
    method: 'GET',
    path: '/v1/health',
    roles: 'PUBLIC',
    summaryEn: 'Check API health, weather cache cells, and WebSocket clients',
    summaryAr: 'فحص حالة الخادم وخلايا كاش الطقس واتصالات البث',
    executable: true,
  },
  {
    id: 'weather',
    method: 'GET',
    path: '/v1/weather/live?lat=30.0444&lng=31.2357',
    roles: 'AUTHENTICATED',
    summaryEn: 'Proxy live Open-Meteo weather with 2.2 km spatial grid cache',
    summaryAr: 'جلب الطقس الحي عبر Open-Meteo مع كاش مكاني 2.2 كم',
    executable: true,
  },
  {
    id: 'categories',
    method: 'GET',
    path: '/v1/worker-categories',
    roles: 'AUTHENTICATED',
    summaryEn: 'List field worker categories and tracking policies',
    summaryAr: 'عرض فئات العاملين الميدانيين وسياسات التتبع',
    executable: true,
  },
  {
    id: 'attendance',
    method: 'GET',
    path: '/v1/attendance',
    roles: 'SUPER_ADMIN, DIRECT_MANAGER, EMPLOYEE',
    summaryEn: 'Query RBAC-scoped attendance & weather snapshot ledger',
    summaryAr: 'استعلام سجل الحضور والطقس المقيد بالصلاحيات',
    executable: true,
  },
  {
    id: 'challenge',
    method: 'POST',
    path: '/v1/auth/biometric/challenge',
    roles: 'PUBLIC',
    summaryEn: 'Issue 256-bit single-use CSPRNG nonce (60s TTL)',
    summaryAr: 'إصدار رمز nonce أحادي الاستخدام للمصادقة الحيوية',
    executable: true,
    defaultBody: { deviceId: 'dev-emp-01' },
  },
  {
    id: 'otp',
    method: 'POST',
    path: '/v1/auth/register/otp/request',
    roles: 'PUBLIC',
    summaryEn: 'Request rate-limited SMS OTP (max 3 per 15 min)',
    summaryAr: 'طلب رمز تحقق SMS محدد بمعدل (3 كل 15 دقيقة)',
    executable: true,
    defaultBody: { mobileNumber: '+201099887766', locale: 'ar' },
  },
  {
    id: 'audit',
    method: 'GET',
    path: '/v1/admin/audit-logs',
    roles: 'SUPER_ADMIN',
    summaryEn: 'Read immutable audit logs (returns 403 for non-admins)',
    summaryAr: 'قراءة سجل التدقيق غير القابل للتعديل (403 لغير المشرف)',
    executable: true,
  },
];
