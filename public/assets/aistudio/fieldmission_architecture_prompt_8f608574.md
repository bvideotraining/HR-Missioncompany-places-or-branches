# Complete System Architecture Prompt — FieldMission (AR / EN Bilingual Spec)

Act as a Senior Full-Stack Android & Backend Architect. Design and implement **FieldMission** (`com.mecg.fieldmission`): a production-grade Android platform to register employees' missions, track their real-time locations, and record **off-site check-in and check-out with GPS location, authoritative server time, and live weather snapshots** across diverse field worker categories. The entire application interface must support runtime **Arabic (RTL) and English (LTR)** switching.

## 1. Confirmed Technology Stack
- **Android Client**: Kotlin 2.0 + Jetpack Compose + Material 3 + Coroutines/Flow (Min SDK 26, Target SDK 35)
- **Localization (AR / EN)**: Runtime Arabic (`values-ar`, `LayoutDirection.Rtl`) and English (`values`, `LayoutDirection.Ltr`) toggle synced with `users.preferred_locale` and `Accept-Language` headers
- **Biometrics**: On-device `BiometricPrompt` (`BIOMETRIC_STRONG`: fingerprint & Class 3 face) unlocked by hardware-backed StrongBox/Keystore EC P-256 keys with server-verified ECDSA challenge-response (zero biometric template egress)
- **Backend API**: Ktor Server (Netty + Coroutines) at `https://api.fieldmission.internal/v1`
- **Database**: PostgreSQL 16 + PostGIS 3.4
- **Real-Time & Maps**: Bi-directional WebSockets + PostGIS `GEOGRAPHY(POINT, 4326)` + Google Maps SDK for Compose
- **Weather Provider**: Open-Meteo (no key / server proxy) (server-side fetch only, spatial grid cache TTL 15 min)
- **Push Notifications**: FCM HTTP v1 with localized Arabic/English templates
- **SMS OTP Provider**: Unifonic SMS (180s TTL)
- **Enabled Optional Modules**: offlineRoomQueue, antiMockLocation, severeWeatherAlerts, certPinning, photoProofCheckin, keyAttestation, redisPubSub, bilingualPushTemplates

---

## 2. RBAC Roles & Field Worker Categories
### Three-Tier Roles
- `SUPER_ADMIN` (المشرف العام): Full global access, RBAC management, category policy tuning, audit logs.
- `DIRECT_MANAGER` (المدير المباشر): Scoped strictly to direct reports (`manager_id = actorId`), live map room, approvals, attendance/weather alerts.
- `EMPLOYEE` (الموظف): Self-registration, personal missions, weather-verified check-in/out, shift-bound GPS streaming.

### Enabled Off-Site Worker Categories
- **DRIVER** (Drivers / السائقون): Moving GPS 10s, Stationary 90s · Geofence: Flexible start / strict delivery pin · Weather: Mandatory + rain/wind safety alert · Proof: GPS + note; optional delivery photo
- **ADMIN_REP** (Admin Representatives / المندوبون الإداريون): Moving GPS 15s, Stationary 120s · Geofence: 200m radius around target office · Weather: Mandatory at check-in and check-out · Proof: Receipt photo or ticket ref (optional)
- **PROCUREMENT** (Procurement & Purchasing / المشتريات والتوريد): Moving GPS 20s, Stationary 150s · Geofence: 150m radius around supplier site · Weather: Mandatory at check-in and check-out · Proof: Invoice/quote photo + remark
- **FIELD_LABOR** (Field / Low-Profile Workers / العمال الميدانيون): Moving GPS 45s, Stationary 300s · Geofence: Strict 100m geofence + offline queue · Weather: Mandatory + heat/storm exposure alert · Proof: Required site photo or supervisor check
- **WHITE_COLLAR** (White-Collar Off-Site Staff / الموظفون الإداريون بالخارج): Moving GPS 30s, Stationary 180s · Geofence: Flexible with reverse-geocoded site label · Weather: Mandatory at check-in and check-out · Proof: Optional structured meeting note

### Permission Matrix
| Capability | SUPER_ADMIN | DIRECT_MANAGER | EMPLOYEE |
| :--- | :--- | :--- | :--- |
| Approve pending employee accounts | ALLOW | SCOPED | DENY |
| Assign or modify RBAC roles | ALLOW | DENY | DENY |
| Edit worker category policies | ALLOW | DENY | DENY |
| Record weather-verified check-in/out | ALLOW | ALLOW | ALLOW |
| View attendance & weather reports | ALLOW | SCOPED | SCOPED |
| Review flagged mock/offline events | ALLOW | SCOPED | DENY |
| Create and assign missions | ALLOW | SCOPED | SCOPED |
| Approve, reject, or cancel missions | ALLOW | SCOPED | DENY |
| Advance execution status (en-route/complete) | ALLOW | SCOPED | SCOPED |
| Live Google Maps WS stream | ALLOW | SCOPED | DENY |
| Inspect historical mission polyline trail | ALLOW | SCOPED | SCOPED |
| Revoke device & biometric key | ALLOW | SCOPED | SCOPED |
| Read immutable audit logs | ALLOW | DENY | DENY |

---

## 3. Off-Site Check-In / Check-Out (Location + Time + Weather)
- Every check-in (`CHECK_IN`) and check-out (`CHECK_OUT`) records:
  1. WGS84 GPS coordinates (`GEOGRAPHY(POINT, 4326)`), horizontal accuracy (m), reverse-geocoded `address_label_ar` / `address_label_en`, and server-computed `ST_Distance` / `ST_DWithin` geofence status.
  2. Dual timestamps: `captured_at_client`, authoritative UTC `recorded_at_server`, and IANA `timezone` (e.g. `Africa/Cairo`).
  3. Server-fetched `weather_snapshots`: `temperature_c`, `feels_like_c`, `humidity_pct`, `wind_speed_kmh`, `precipitation_mm`, `condition_code`, `condition_ar`, `condition_en`, `is_severe_alert`.
  4. Worker category snapshot (`worker_category_id`) and `Idempotency-Key` UUID to prevent duplicates on flaky cellular links.
- **Anti-Spoofing & Offline Mode**: Client-supplied weather values are ignored. If offline, enqueue in Room (`OFFLINE_QUEUED`) and attach `WEATHER_PENDING` / historical weather backfill on sync. Severe weather thresholds (e.g., ≥42°C, ≤2°C, wind ≥45 km/h, rain ≥10 mm) emit localized FCM safety alerts to the direct manager.
- **Weather Cache**: Round coordinates to ~0.02° (~2.2 km grid cell) and cache for 15 minutes.

---

## 4. PostgreSQL 16 + PostGIS Database Schema (DDL)
```sql
-- FieldMission Database Bootstrap (PostgreSQL 16 + PostGIS 3.4)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";
CREATE EXTENSION IF NOT EXISTS "citext";

-- Core Enum Types
CREATE TYPE user_status AS ENUM ('PENDING_OTP', 'PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'ARCHIVED');
CREATE TYPE otp_purpose AS ENUM ('REGISTER', 'PASSWORD_RESET', 'DEVICE_BIND', 'MOBILE_CHANGE');
CREATE TYPE role_code AS ENUM ('SUPER_ADMIN', 'DIRECT_MANAGER', 'EMPLOYEE');
CREATE TYPE worker_category_code AS ENUM ('DRIVER', 'ADMIN_REP', 'PROCUREMENT', 'FIELD_LABOR', 'WHITE_COLLAR');
CREATE TYPE attendance_event_type AS ENUM ('CHECK_IN', 'CHECK_OUT');
CREATE TYPE attendance_sync_state AS ENUM ('SYNCED', 'OFFLINE_QUEUED', 'FLAGGED');
CREATE TYPE weather_availability AS ENUM ('AVAILABLE', 'WEATHER_PENDING', 'FALLBACK_CACHED', 'UNAVAILABLE');
CREATE TYPE mission_status AS ENUM (
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'EN_ROUTE',
  'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'REJECTED'
);
CREATE TYPE mission_priority AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
CREATE TYPE notification_delivery_status AS ENUM ('QUEUED', 'SENT', 'FAILED', 'READ');
CREATE TYPE app_locale AS ENUM ('ar', 'en');

-- Table: roles
-- Canonical three-tier RBAC role registry with bilingual display labels.
CREATE TABLE roles (
  id SMALLSERIAL PRIMARY KEY,
  code role_code NOT NULL UNIQUE,
  name_ar VARCHAR(80) NOT NULL,
  name_en VARCHAR(80) NOT NULL,
  hierarchy_level SMALLINT NOT NULL CHECK (hierarchy_level > 0)
);

-- Table: permissions
-- Fine-grained permission catalog enforced by Ktor route guards.
CREATE TABLE permissions (
  id SERIAL PRIMARY KEY,
  code VARCHAR(100) NOT NULL UNIQUE,
  domain VARCHAR(40) NOT NULL,
  description_ar TEXT NOT NULL,
  description_en TEXT NOT NULL
);

-- Table: role_permissions
-- Many-to-many role-permission binding with explicit data scope.
CREATE TABLE role_permissions (
  role_id SMALLINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  scope_type VARCHAR(20) NOT NULL DEFAULT 'SELF'
    CHECK (scope_type IN ('GLOBAL', 'DIRECT_TEAM', 'SELF')),
  PRIMARY KEY (role_id, permission_id)
);

-- Table: departments
-- Organizational units for scoping teams and reporting.
CREATE TABLE departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(32) NOT NULL UNIQUE,
  name_ar VARCHAR(120) NOT NULL,
  name_en VARCHAR(120) NOT NULL,
  hq_location GEOGRAPHY(POINT, 4326),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_departments_hq_gist ON departments USING GIST (hq_location);

-- Table: worker_categories
-- Operational policies for off-site categories: Drivers, Admin Reps, Procurement, Field Labor, and White-Collar staff.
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

-- Table: users
-- Master employee table keyed by E.164 mobile number, Argon2id password hash, worker category, locale preference, and direct manager link.
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code VARCHAR(32) NOT NULL UNIQUE,
  full_name_ar VARCHAR(160) NOT NULL,
  full_name_en VARCHAR(160),
  mobile_number VARCHAR(20) NOT NULL UNIQUE CHECK (mobile_number ~ '^\+[1-9][0-9]{7,14}$'),
  email CITEXT UNIQUE,
  password_hash TEXT NOT NULL,
  role_id SMALLINT NOT NULL REFERENCES roles(id),
  worker_category_id SMALLINT NOT NULL REFERENCES worker_categories(id),
  department_id UUID REFERENCES departments(id),
  manager_id UUID REFERENCES users(id),
  preferred_locale app_locale NOT NULL DEFAULT 'ar',
  status user_status NOT NULL DEFAULT 'PENDING_OTP',
  failed_login_attempts SMALLINT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  mobile_verified_at TIMESTAMPTZ,
  approved_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX idx_users_manager ON users (manager_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_users_status ON users (status) WHERE deleted_at IS NULL;
CREATE INDEX idx_users_category ON users (worker_category_id);

-- Table: otp_verifications
-- Hashed single-use SMS OTP records with expiry, purpose, and brute-force attempt caps.
CREATE TABLE otp_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile_number VARCHAR(20) NOT NULL,
  purpose otp_purpose NOT NULL,
  code_hash BYTEA NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 5,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  request_ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_otp_lookup ON otp_verifications (mobile_number, purpose, expires_at) WHERE consumed_at IS NULL;

-- Table: user_devices
-- Registered Android device inventory linked to FCM push tokens and revocation state.
CREATE TABLE user_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_fingerprint VARCHAR(128) NOT NULL,
  device_model VARCHAR(120) NOT NULL,
  android_api_level SMALLINT NOT NULL,
  app_version VARCHAR(32) NOT NULL,
  fcm_token TEXT,
  is_trusted BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_fingerprint)
);
CREATE INDEX idx_devices_active_user ON user_devices (user_id) WHERE revoked_at IS NULL;

-- Table: biometric_keys
-- Public EC P-256 keys from StrongBox/Keystore only—zero biometric templates ever touch the database.
CREATE TABLE biometric_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
  key_alias VARCHAR(100) NOT NULL,
  algorithm VARCHAR(24) NOT NULL DEFAULT 'ES256' CHECK (algorithm IN ('ES256', 'RS256')),
  public_key_spki_pem TEXT NOT NULL,
  modality_hint VARCHAR(32) NOT NULL DEFAULT 'BIOMETRIC_STRONG',
  is_strongbox_backed BOOLEAN NOT NULL DEFAULT FALSE,
  attestation_chain JSONB,
  revoked_at TIMESTAMPTZ,
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_active_biometric_device ON biometric_keys (device_id) WHERE revoked_at IS NULL;

-- Table: auth_challenges
-- Single-use cryptographic nonces (60s TTL) protecting biometric ECDSA login against replay attacks.
CREATE TABLE auth_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id UUID NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
  nonce_b64 VARCHAR(128) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_challenges_expiry ON auth_challenges (expires_at) WHERE used_at IS NULL;

-- Table: refresh_tokens
-- Hashed refresh token family chains supporting rotation and automatic reuse revocation.
CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES user_devices(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  replaced_by_id UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_refresh_family ON refresh_tokens (family_id);
CREATE INDEX idx_refresh_user_active ON refresh_tokens (user_id) WHERE revoked_at IS NULL;

-- Table: weather_snapshots
-- Immutable server-fetched weather snapshots cached by spatial cell (~2km) for off-site attendance records.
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
  raw_payload JSONB,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_weather_grid_fetched ON weather_snapshots (grid_key, fetched_at DESC);
CREATE INDEX idx_weather_location_gist ON weather_snapshots USING GIST (location);

-- Table: attendance_events
-- Off-site check-in/check-out ledger binding GPS coordinates, server UTC + local timezone, weather snapshot, worker category, and offline sync state.
CREATE TABLE attendance_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id),
  worker_category_id SMALLINT NOT NULL REFERENCES worker_categories(id),
  mission_id UUID REFERENCES missions(id),
  event_type attendance_event_type NOT NULL,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  accuracy_m REAL NOT NULL CHECK (accuracy_m >= 0),
  address_label_ar TEXT,
  address_label_en TEXT,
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
CREATE INDEX idx_attendance_user_time ON attendance_events (user_id, recorded_at_server DESC);
CREATE INDEX idx_attendance_location_gist ON attendance_events USING GIST (location);
CREATE INDEX idx_attendance_mission ON attendance_events (mission_id) WHERE mission_id IS NOT NULL;
CREATE INDEX idx_attendance_flagged ON attendance_events (sync_state) WHERE sync_state <> 'SYNCED';

-- Table: missions
-- Core field missions table storing target geography, geofence radius, schedule, ownership, and lifecycle state.
CREATE TABLE missions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code VARCHAR(32) NOT NULL UNIQUE,
  title_ar VARCHAR(200) NOT NULL,
  title_en VARCHAR(200),
  description TEXT,
  employee_id UUID NOT NULL REFERENCES users(id),
  manager_id UUID NOT NULL REFERENCES users(id),
  created_by UUID NOT NULL REFERENCES users(id),
  destination GEOGRAPHY(POINT, 4326) NOT NULL,
  destination_address TEXT NOT NULL,
  geofence_radius_m INT NOT NULL DEFAULT 150 CHECK (geofence_radius_m BETWEEN 25 AND 5000),
  priority mission_priority NOT NULL DEFAULT 'NORMAL',
  status mission_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  scheduled_start_at TIMESTAMPTZ NOT NULL,
  scheduled_end_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (scheduled_end_at > scheduled_start_at)
);
CREATE INDEX idx_missions_employee_status ON missions (employee_id, status);
CREATE INDEX idx_missions_manager_status ON missions (manager_id, status);
CREATE INDEX idx_missions_dest_gist ON missions USING GIST (destination);

-- Table: mission_status_history
-- Append-only state transition ledger recording actor, reason, and coordinates.
CREATE TABLE mission_status_history (
  id BIGSERIAL PRIMARY KEY,
  mission_id UUID NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  from_status mission_status,
  to_status mission_status NOT NULL,
  changed_by UUID NOT NULL REFERENCES users(id),
  reason TEXT,
  location GEOGRAPHY(POINT, 4326),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_msh_mission_time ON mission_status_history (mission_id, created_at DESC);

-- Table: mission_checkins
-- Mission-specific arrival/departure proofs linked directly to attendance events and photos.
CREATE TABLE mission_checkins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id UUID NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  attendance_event_id UUID NOT NULL REFERENCES attendance_events(id),
  proof_type VARCHAR(24) NOT NULL CHECK (proof_type IN ('PHOTO', 'SIGNATURE', 'NOTE', 'QR')),
  storage_key TEXT,
  summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_checkins_mission ON mission_checkins (mission_id, created_at DESC);

-- Table: location_pings
-- High-volume real-time GPS breadcrumbs ingested over WebSockets with anti-mock telemetry.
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

CREATE TABLE location_pings_2026_12 PARTITION OF location_pings
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

CREATE INDEX idx_pings_mission_time ON location_pings (mission_id, recorded_at DESC);
CREATE INDEX idx_pings_user_time ON location_pings (user_id, recorded_at DESC);
CREATE INDEX idx_pings_location_gist ON location_pings USING GIST (location);

-- Table: notifications
-- Persisted bilingual in-app notification inbox coupled with FCM HTTP v1 delivery state.
CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(60) NOT NULL,
  title_ar VARCHAR(200) NOT NULL,
  title_en VARCHAR(200) NOT NULL,
  body_ar TEXT NOT NULL,
  body_en TEXT NOT NULL,
  data_payload JSONB,
  delivery_status notification_delivery_status NOT NULL DEFAULT 'QUEUED',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_notifications_inbox ON notifications (recipient_id, created_at DESC) WHERE read_at IS NULL;

-- Table: audit_logs
-- Immutable security and compliance audit trail tracking RBAC edits, key bindings, and flagged attendance.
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
CREATE INDEX idx_audit_entity ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_logs (actor_id, created_at DESC);

-- Seed Core Roles
INSERT INTO roles (code, name_ar, name_en, hierarchy_level) VALUES
  ('SUPER_ADMIN', 'المشرف العام', 'Super Admin', 100),
  ('DIRECT_MANAGER', 'المدير المباشر', 'Direct Manager', 50),
  ('EMPLOYEE', 'الموظف', 'Employee', 10)
ON CONFLICT (code) DO NOTHING;

-- Seed Field Worker Categories
INSERT INTO worker_categories (
  code, name_ar, name_en, moving_ping_interval_sec, stationary_ping_interval_sec,
  require_geofence_checkin, require_photo_proof, require_weather_snapshot, default_geofence_m
) VALUES
  ('DRIVER', 'السائقون', 'Drivers', 10, 90, FALSE, FALSE, TRUE, 150),
  ('ADMIN_REP', 'المندوبون الإداريون', 'Admin Representatives', 15, 120, TRUE, FALSE, TRUE, 200),
  ('PROCUREMENT', 'المشتريات والتوريد', 'Procurement & Purchasing', 20, 150, TRUE, TRUE, TRUE, 150),
  ('FIELD_LABOR', 'العمال الميدانيون', 'Field / Low-Profile Workers', 45, 300, TRUE, TRUE, TRUE, 100),
  ('WHITE_COLLAR', 'الموظفون الإداريون بالخارج', 'White-Collar Off-Site Staff', 30, 180, FALSE, FALSE, TRUE, 200)
ON CONFLICT (code) DO NOTHING;
```

---

## 5. Ktor REST & WebSocket API Specifications

### `POST /v1/auth/register/otp/request`
- **Summary**: Request SMS OTP for employee registration
- **Roles**: PUBLIC
- **Headers**: `Accept-Language: ar | en`, `Content-Type: application/json`
- **Statuses**: 200 (OTP dispatched) · 409 (Mobile already registered) · 429 (Rate limit exceeded)
- **Request**:
```json
{
  "mobileNumber": "+201012345678",
  "locale": "ar"
}
```
- **Response**:
```json
{
  "requestId": "9a1f2c7b-3e44-4d1f-9a21-6c8b2d5a0112",
  "expiresInSeconds": 180,
  "retryAfterSeconds": 60,
  "message": "تم إرسال رمز التحقق إلى رقم الجوال"
}
```

### `POST /v1/auth/register/complete`
- **Summary**: Complete registration with OTP, password, and category
- **Roles**: PUBLIC
- **Headers**: `Content-Type: application/json`, `Accept-Language: ar | en`
- **Statuses**: 201 (Created pending manager/admin approval) · 400 (Invalid OTP or weak password) · 423 (OTP locked after max attempts)
- **Request**:
```json
{
  "mobileNumber": "+201012345678",
  "otpCode": "482913",
  "fullNameAr": "أحمد محمد حسن",
  "fullNameEn": "Ahmed Mohamed Hassan",
  "employeeCode": "EMP-1084",
  "password": "Str0ng!FieldPass#2026",
  "requestedCategory": "DRIVER",
  "preferredLocale": "ar",
  "device": {
    "fingerprint": "sha256:9f2c...",
    "model": "Samsung Galaxy A55",
    "androidApiLevel": 34,
    "appVersion": "1.0.0"
  }
}
```
- **Response**:
```json
{
  "userId": "3d8c4560-a111-4be9-8d11-118f093d2001",
  "status": "PENDING_APPROVAL",
  "preferredLocale": "ar",
  "workerCategory": "DRIVER",
  "nextStep": "WAIT_MANAGER_APPROVAL"
}
```

### `POST /v1/auth/login/password`
- **Summary**: Login with mobile number and password
- **Roles**: PUBLIC
- **Headers**: `Content-Type: application/json`, `Accept-Language: ar | en`
- **Statuses**: 200 (Authenticated successfully) · 401 (Invalid credentials) · 403 (Account pending or suspended) · 423 (Temporarily locked)
- **Request**:
```json
{
  "mobileNumber": "+201012345678",
  "password": "Str0ng!FieldPass#2026",
  "deviceFingerprint": "sha256:9f2c...",
  "fcmToken": "fcm_token_xyz..."
}
```
- **Response**:
```json
{
  "accessToken": "eyJhbGciOiJFZERTQSIs...",
  "refreshToken": "rt_8c91a4f7b2e0...",
  "expiresInSeconds": 900,
  "biometricEnrolled": false,
  "user": {
    "id": "3d8c4560-a111-4be9-8d11-118f093d2001",
    "role": "EMPLOYEE",
    "workerCategory": "DRIVER",
    "preferredLocale": "ar",
    "fullNameAr": "أحمد محمد حسن",
    "fullNameEn": "Ahmed Mohamed Hassan"
  }
}
```

### `POST /v1/auth/token/refresh`
- **Summary**: Rotate refresh token and issue new access JWT
- **Roles**: PUBLIC
- **Headers**: `Content-Type: application/json`
- **Statuses**: 200 (Token rotated) · 401 (Expired, revoked, or reused token)
- **Request**:
```json
{
  "refreshToken": "rt_8c91a4f7b2e0...",
  "deviceFingerprint": "sha256:9f2c..."
}
```
- **Response**:
```json
{
  "accessToken": "eyJhbGciOiJFZERTQSIs...",
  "refreshToken": "rt_new_a18e44c2...",
  "expiresInSeconds": 900
}
```

### `POST /v1/auth/logout`
- **Summary**: Logout and revoke current device session
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Session revoked)
- **Response**:
```json
{ "loggedOut": true }
```

### `POST /v1/auth/biometric/enroll`
- **Summary**: Enroll StrongBox/Keystore EC P-256 public key
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 201 (Public key bound to device) · 400 (Invalid key or attestation chain)
- **Request**:
```json
{
  "deviceId": "8f10a22e-b022-4cf0-91a0-7218ad410101",
  "keyAlias": "fm_bio_ec256_v1",
  "algorithm": "ES256",
  "modalityHint": "BIOMETRIC_STRONG",
  "isStrongBoxBacked": true,
  "publicKeySpkiPem": "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...\n-----END PUBLIC KEY-----",
  "attestationChain": ["MIIB...", "MIIC..."]
}
```
- **Response**:
```json
{
  "keyId": "11e77d19-201a-4dc1-891c-6a212e9a1920",
  "enrolled": true,
  "strongBoxVerified": true
}
```

### `POST /v1/auth/biometric/challenge`
- **Summary**: Issue single-use nonce for biometric login
- **Roles**: PUBLIC
- **Headers**: `Content-Type: application/json`
- **Statuses**: 200 (Challenge issued) · 404 (No active biometric key for device)
- **Request**:
```json
{
  "deviceId": "8f10a22e-b022-4cf0-91a0-7218ad410101",
  "mobileNumber": "+201012345678"
}
```
- **Response**:
```json
{
  "challengeId": "5a33b9a0-6e81-41e8-935d-31b6067e8831",
  "nonceB64": "x8KjL2pQ9nW4tY7zB1vM5cR8sF0gH3jK6lP2mN4oR1U",
  "expiresInSeconds": 60
}
```

### `POST /v1/auth/biometric/verify`
- **Summary**: Verify ECDSA biometric signature and issue JWT
- **Roles**: PUBLIC
- **Headers**: `Content-Type: application/json`
- **Statuses**: 200 (Verified and issued tokens) · 401 (Invalid signature or expired/replayed nonce)
- **Request**:
```json
{
  "challengeId": "5a33b9a0-6e81-41e8-935d-31b6067e8831",
  "deviceId": "8f10a22e-b022-4cf0-91a0-7218ad410101",
  "clientTimestamp": "2026-12-23T12:40:12Z",
  "signatureB64": "MEUCIQD7mK...",
  "fcmToken": "fcm_token_xyz..."
}
```
- **Response**:
```json
{
  "accessToken": "eyJhbGciOiJFZERTQSIs...",
  "refreshToken": "rt_bio_9f0e2c...",
  "expiresInSeconds": 900,
  "authMethod": "BIOMETRIC_ES256"
}
```

### `DELETE /v1/devices/{deviceId}`
- **Summary**: Revoke lost device and attached biometric keys
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER, EMPLOYEE
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Device revoked) · 403 (Not allowed to revoke this device)
- **Response**:
```json
{ "deviceId": "8f10a22e-...", "revoked": true }
```

### `POST /v1/users/{userId}/approve`
- **Summary**: Approve pending employee and assign role/category/manager
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Account approved) · 403 (Role escalation forbidden)
- **Request**:
```json
{
  "role": "EMPLOYEE",
  "workerCategory": "PROCUREMENT",
  "managerId": "7c22d900-1122-4a8e-9b10-001122334455",
  "departmentId": "b1903421-98a1-4cd3-8822-aa33bb44cc55"
}
```
- **Response**:
```json
{
  "userId": "3d8c4560-a111-4be9-8d11-118f093d2001",
  "status": "ACTIVE",
  "workerCategory": "PROCUREMENT",
  "approvedAt": "2026-12-23T12:45:00Z"
}
```

### `PATCH /v1/users/me/locale`
- **Summary**: Update user preferred UI and FCM locale (ar/en)
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Locale updated)
- **Request**:
```json
{ "preferredLocale": "en" }
```
- **Response**:
```json
{ "preferredLocale": "en", "updatedAt": "2026-12-23T12:46:11Z" }
```

### `GET /v1/worker-categories`
- **Summary**: List field worker categories and tracking policies
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`, `Accept-Language: ar | en`
- **Statuses**: 200 (Returned category configs)
- **Response**:
```json
{
  "categories": [
    {
      "code": "DRIVER",
      "name": "سائق / Driver",
      "movingPingIntervalSec": 10,
      "stationaryPingIntervalSec": 90,
      "requireGeofenceCheckin": false,
      "requirePhotoProof": false,
      "requireWeatherSnapshot": true
    }
  ]
}
```

### `POST /v1/attendance/check-in`
- **Summary**: Register off-site check-in with location, time, and weather snapshot
- **Roles**: EMPLOYEE, DIRECT_MANAGER, SUPER_ADMIN
- **Headers**: `Authorization: Bearer <JWT>`, `Idempotency-Key: <UUID>`, `Accept-Language: ar | en`
- **Statuses**: 201 (Check-in and weather recorded) · 409 (Duplicate Idempotency-Key or open shift) · 422 (Outside geofence or mock location rejected)
- **Request**:
```json
{
  "missionId": "d21044b1-7f12-40c9-a245-1234567890ab",
  "latitude": 30.044420,
  "longitude": 31.235712,
  "accuracyMeters": 11.4,
  "capturedAtClient": "2026-12-23T08:05:14Z",
  "timezone": "Africa/Cairo",
  "isMockLocation": false,
  "photoObjectKey": "proofs/2026/12/checkin_001.jpg",
  "notes": "بداية الوردية أمام مخزن مدينة نصر"
}
```
- **Response**:
```json
{
  "attendanceId": "f4a19920-66d2-4d91-9e12-8b0a1f701234",
  "eventType": "CHECK_IN",
  "recordedAtServer": "2026-12-23T08:05:15Z",
  "timezone": "Africa/Cairo",
  "workerCategory": "DRIVER",
  "withinGeofence": true,
  "distanceFromTargetMeters": 42.6,
  "syncState": "SYNCED",
  "weather": {
    "availability": "AVAILABLE",
    "provider": "open_meteo",
    "conditionAr": "صافي جزئيًا",
    "conditionEn": "Partly Cloudy",
    "temperatureC": 19.4,
    "feelsLikeC": 18.8,
    "humidityPct": 54,
    "windSpeedKmh": 14.2,
    "precipitationMm": 0.0,
    "isSevereAlert": false,
    "fetchedAt": "2026-12-23T08:00:02Z"
  }
}
```

### `POST /v1/attendance/check-out`
- **Summary**: Register off-site check-out with closing weather snapshot
- **Roles**: EMPLOYEE, DIRECT_MANAGER, SUPER_ADMIN
- **Headers**: `Authorization: Bearer <JWT>`, `Idempotency-Key: <UUID>`
- **Statuses**: 201 (Check-out recorded) · 404 (Matching open check-in not found)
- **Request**:
```json
{
  "checkInAttendanceId": "f4a19920-66d2-4d91-9e12-8b0a1f701234",
  "latitude": 30.062630,
  "longitude": 31.249670,
  "accuracyMeters": 14.0,
  "capturedAtClient": "2026-12-23T16:12:04Z",
  "timezone": "Africa/Cairo",
  "isMockLocation": false,
  "notes": "تم تسليم الشحنة والعودة"
}
```
- **Response**:
```json
{
  "attendanceId": "c8b21190-55d1-4a02-9f44-99a01b221009",
  "eventType": "CHECK_OUT",
  "recordedAtServer": "2026-12-23T16:12:06Z",
  "shiftDurationMinutes": 487,
  "weather": {
    "availability": "AVAILABLE",
    "conditionAr": "رياح خفيفة",
    "conditionEn": "Light Breeze",
    "temperatureC": 16.2,
    "humidityPct": 61,
    "windSpeedKmh": 21.5,
    "isSevereAlert": false
  }
}
```

### `GET /v1/attendance`
- **Summary**: Query attendance ledger filtered by category, date, and weather alert
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER, EMPLOYEE
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Ledger page returned)
- **Response**:
```json
{
  "items": [
    {
      "id": "f4a19920-...",
      "employeeName": "أحمد محمد حسن",
      "workerCategory": "DRIVER",
      "eventType": "CHECK_IN",
      "recordedAtServer": "2026-12-23T08:05:15Z",
      "temperatureC": 19.4,
      "conditionAr": "صافي جزئيًا",
      "syncState": "SYNCED"
    }
  ],
  "nextCursor": "eyJpZCI6..."
}
```

### `POST /v1/missions`
- **Summary**: Create field mission with destination geofence
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER, EMPLOYEE
- **Headers**: `Authorization: Bearer <JWT>`, `Idempotency-Key: <UUID>`
- **Statuses**: 201 (Mission created) · 403 (Target employee out of scope)
- **Request**:
```json
{
  "titleAr": "استلام عروض أسعار - المنطقة الصناعية",
  "titleEn": "Collect Supplier Quotes - Industrial Zone",
  "employeeId": "3d8c4560-a111-4be9-8d11-118f093d2001",
  "destinationLat": 30.013056,
  "destinationLng": 31.208853,
  "destinationAddress": "المنطقة الصناعية الثالثة، 6 أكتوبر",
  "geofenceRadiusMeters": 150,
  "priority": "HIGH",
  "scheduledStartAt": "2026-12-24T07:30:00Z",
  "scheduledEndAt": "2026-12-24T11:30:00Z"
}
```
- **Response**:
```json
{
  "id": "d21044b1-7f12-40c9-a245-1234567890ab",
  "referenceCode": "MSN-2026-0042",
  "status": "APPROVED"
}
```

### `PATCH /v1/missions/{missionId}/status`
- **Summary**: Transition mission lifecycle status
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER, EMPLOYEE
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Transition applied) · 409 (Invalid state transition)
- **Request**:
```json
{
  "toStatus": "EN_ROUTE",
  "latitude": 30.04442,
  "longitude": 31.23571,
  "reason": "انطلاق من موقع الانطلاق"
}
```
- **Response**:
```json
{
  "missionId": "d21044b1-7f12-40c9-a245-1234567890ab",
  "fromStatus": "APPROVED",
  "toStatus": "EN_ROUTE",
  "updatedAt": "2026-12-24T07:32:10Z"
}
```

### `GET /v1/missions/{missionId}/trail`
- **Summary**: Fetch mission breadcrumb trail for manager map polyline
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Trail returned)
- **Response**:
```json
{
  "missionId": "d21044b1-...",
  "pointCount": 148,
  "points": [
    { "lat": 30.04442, "lng": 31.23571, "ts": "2026-12-24T07:32:10Z", "speedMps": 11.2, "isMock": false }
  ]
}
```

### `WS /v1/ws/tracking/employee`
- **Summary**: Bi-directional WebSocket for live employee GPS ingest
- **Roles**: EMPLOYEE
- **Headers**: `Sec-WebSocket-Protocol: bearer, <JWT>`
- **Statuses**: 101 (Switching Protocols) · 4001 (WS Close: Unauthorized) · 4029 (WS Close: Rate limited)
- **Request**:
```json
{
  "type": "PING",
  "missionId": "d21044b1-7f12-40c9-a245-1234567890ab",
  "lat": 30.02510,
  "lng": 31.21944,
  "accuracyM": 8.5,
  "speedMps": 13.4,
  "bearingDeg": 245.0,
  "batteryPct": 78,
  "isMockLocation": false,
  "capturedAt": "2026-12-24T07:41:05Z"
}
```
- **Response**:
```json
{
  "type": "ACK",
  "recordedAt": "2026-12-24T07:41:06Z",
  "withinGeofence": false,
  "distanceMeters": 1420.3,
  "nextRecommendedIntervalSec": 15
}
```

### `WS /v1/ws/tracking/manager`
- **Summary**: Manager live map broadcast WebSocket stream
- **Roles**: SUPER_ADMIN, DIRECT_MANAGER
- **Headers**: `Sec-WebSocket-Protocol: bearer, <JWT>`
- **Statuses**: 101 (Connected to supervisor room) · 4003 (WS Close: Forbidden)
- **Request**:
```json
{
  "type": "SUBSCRIBE",
  "workerCategories": ["DRIVER", "PROCUREMENT", "ADMIN_REP"],
  "bounds": { "minLat": 29.9, "minLng": 31.0, "maxLat": 30.2, "maxLng": 31.5 }
}
```
- **Response**:
```json
{
  "type": "LOCATION_UPDATE",
  "employeeId": "3d8c4560-...",
  "workerCategory": "DRIVER",
  "missionId": "d21044b1-...",
  "lat": 30.02510,
  "lng": 31.21944,
  "status": "EN_ROUTE",
  "lastWeatherTempC": 19.4,
  "isMockLocation": false,
  "recordedAt": "2026-12-24T07:41:06Z"
}
```

### `POST /v1/tracking/pings/batch`
- **Summary**: Batch sync offline Room GPS queue on reconnect
- **Roles**: EMPLOYEE
- **Headers**: `Authorization: Bearer <JWT>`, `Idempotency-Key: <UUID>`
- **Statuses**: 202 (Batch ingested)
- **Request**:
```json
{
  "missionId": "d21044b1-...",
  "pings": [
    { "lat": 30.031, "lng": 31.224, "accuracyM": 12.0, "isMockLocation": false, "capturedAt": "2026-12-24T07:35:00Z" }
  ]
}
```
- **Response**:
```json
{ "accepted": 1, "rejectedMock": 0, "duplicatesSkipped": 0 }
```

### `GET /v1/notifications`
- **Summary**: List localized notification inbox
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`, `Accept-Language: ar | en`
- **Statuses**: 200 (Inbox returned)
- **Response**:
```json
{
  "unreadCount": 2,
  "items": [
    {
      "id": "e10022...",
      "eventType": "WEATHER_ALERT_CHECKIN",
      "title": "تنبيه طقس قاسٍ عند حضور سائق",
      "body": "سجّل أحمد محمد حضورًا في رياح قوية (52 كم/س).",
      "readAt": null,
      "createdAt": "2026-12-23T08:06:00Z"
    }
  ]
}
```

### `PUT /v1/devices/{deviceId}/fcm-token`
- **Summary**: Rotate device FCM push registration token
- **Roles**: AUTHENTICATED
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Token stored)
- **Request**:
```json
{ "fcmToken": "new_fcm_registration_token" }
```
- **Response**:
```json
{ "updated": true }
```

### `GET /v1/admin/audit-logs`
- **Summary**: Query immutable security and RBAC audit logs
- **Roles**: SUPER_ADMIN
- **Headers**: `Authorization: Bearer <JWT>`
- **Statuses**: 200 (Audit page returned) · 403 (SUPER_ADMIN only)
- **Response**:
```json
{
  "items": [
    {
      "id": 4912,
      "action": "REFRESH_TOKEN_REUSE_DETECTED",
      "entityType": "refresh_tokens",
      "actorId": "3d8c4560-...",
      "ipAddress": "41.42.x.x",
      "createdAt": "2026-12-23T11:20:04Z"
    }
  ]
}
```

---

## 6. Registration, Biometric & Token Security Flows
- **Access Token TTL**: 15 min (EdDSA / RS256)
- **Refresh Token TTL**: 30 days (opaque, hashed, rotating family with reuse revocation)
- **Password Hashing**: Argon2id (64 MiB RAM, 3 iterations, pepper + dummy timing check)

### 1. Mobile OTP Registration & Category Binding
1. **app → api** — POST /auth/register/otp/request: Submits mobile and locale. Server normalizes to E.164 and checks rate limit.
2. **api → sms** — Dispatch 6-digit CSPRNG OTP: Persists HMAC-SHA256(otp, pepper) with 180s TTL and max 5 attempts.
3. **app → api** — POST /auth/register/complete: Submits OTP, names, strong password, requested worker category, and device fingerprint.
4. **api → db** — Insert user PENDING_APPROVAL: No JWT issued until admin/manager activates the account and assigns direct manager.

### 2. Hardware Biometric Key Enrollment
1. **user → hw** — Approve BiometricPrompt (Class 3): Checks BiometricManager.canAuthenticate(BIOMETRIC_STRONG).
2. **hw → app** — Generate EC P-256 keypair: Hardware key invalidates automatically if new fingerprints/faces are added.
3. **app → api** — POST /auth/biometric/enroll: Uploads SPKI PEM public key and attestation chain using active Bearer JWT.
4. **api → api** — Verify attestation & save public key: Supersedes any prior active key on that device and records audit event.

### 3. Biometric Challenge-Response Login
1. **app → api** — POST /auth/biometric/challenge: Requests single-use 256-bit CSPRNG nonce (60s TTL).
2. **app → hw** — Sign nonce|deviceId|timestamp: Unlocks CryptoObject(Signature) and produces DER ECDSA signature.
3. **app → api** — POST /auth/biometric/verify: Submits challengeId, signatureB64, timestamp, and current FCM token.
4. **api → db** — Consume nonce + verify + issue JWT: Atomic nonce consumption, ECDSA verify against public_key_spki_pem, token issuance.

### 4. Field Check-In / Check-Out with Weather Snapshot
1. **app → app** — Acquire FusedLocation + Mock Check: If offline, enqueue in Room with Idempotency-Key and sync later as OFFLINE_QUEUED.
2. **app → api** — POST /v1/attendance/check-in: Sends coordinates, client timestamp, IANA timezone, and optional photo proof key.
3. **api → weather** — Lookup spatial grid weather (~2km): Hits 15-min grid cache or queries upstream provider server-side to prevent spoofing.
4. **api → db** — Commit Tx + ST_DWithin + FCM Push: Commits event + weather snapshot atomically, checks geofence, notifies manager in preferred locale.

### 5. Refresh Token Rotation & Reuse Detection
1. **app → api** — POST /v1/auth/token/refresh: Sends opaque refresh token + deviceFingerprint when access token expires.
2. **api → db** — Inspect token_hash & family state: If token was already consumed, assume theft and flag family_id.
3. **api → app** — Return fresh Access + Refresh pair: Client overwrites EncryptedDataStore atomically.

---

## 7. Real-Time Tracking, Manager Maps & Bilingual FCM
- **Adaptive Foreground Service**: En-route interval defaults to **15s** (stationary **120s**), overridden per `worker_categories`. Stops automatically on `CHECK_OUT`.
- **Geofence Radius Default**: **150m** evaluated strictly server-side using PostGIS `ST_DWithin`.
- **WebSockets**: Pass JWT via `Sec-WebSocket-Protocol: bearer, <JWT>` (never query string). Fan out to isolated manager rooms (via Redis Pub/Sub when horizontally scaled).
- **Google Maps Compose**: Category-coded pins (`DRIVER`, `ADMIN_REP`, `PROCUREMENT`, `FIELD_LABOR`, `WHITE_COLLAR`), marker clustering above 40 pins, geofence circles, and simplified mission polyline (`ST_SimplifyPreserveTopology`).
- **Bilingual FCM HTTP v1**: Persist both `title_ar/body_ar` and `title_en/body_en`; dispatch payload matching `recipient.preferred_locale`.

---

## 8. Security Implementation Guidelines (OWASP MASVS)
- [CRITICAL · MASVS-STORAGE-1] **StrongBox/Keystore-backed biometric keys** — Generate non-exportable EC P-256 keys with setInvalidatedByBiometricEnrollment(true). (`KeyGenParameterSpec.Builder(alias, PURPOSE_SIGN).setIsStrongBoxBacked(hasStrongBox)`)
- [CRITICAL · MASVS-STORAGE-1] **Encrypted storage for JWT & refresh tokens** — Persist access/refresh tokens only via Tink AEAD Encrypted DataStore; allowBackup="false". (`android:allowBackup="false" + Tink AES256-GCM DataStore serializer`)
- [HIGH · MASVS-STORAGE-2] **Encrypt offline Room queue via SQLCipher** — Protect queued offline attendance and GPS breadcrumbs at rest with SQLCipher. (`SupportFactory(keyStoreDerivedPassphrase) attached to Room.databaseBuilder`)
- [MEDIUM · MASVS-PLATFORM-3] **Protect sensitive auth & admin screens (FLAG_SECURE)** — Apply FLAG_SECURE on password, OTP, and device-management activities. (`window.setFlags(FLAG_SECURE, FLAG_SECURE)`)
- [CRITICAL · MASVS-AUTH-2] **Zero biometric template egress** — Only X.509 SPKI public keys are transmitted or stored; never capture/upload raw face embeddings. (`Class 3 BiometricPrompt + CryptoObject(Signature) only`)
- [CRITICAL · MASVS-AUTH-1] **Single-use CSPRNG nonce replay protection** — Atomically mark auth_challenges.used_at on verify; expire nonces after 60s. (`UPDATE auth_challenges SET used_at = NOW() WHERE id = :id AND used_at IS NULL AND expires_at > NOW()`)
- [CRITICAL · MASVS-CRYPTO-1] **Argon2id password hashing with dummy timing guard** — Memory >= 64 MiB, iterations >= 3, parallelism = 1, plus dummy hash verify for unknown mobiles. (`Argon2id(memoryKb = 65536, iterations = 3, parallelism = 1)`)
- [CRITICAL · MASVS-AUTH-1] **Asymmetric JWT signing & refresh reuse detection** — 15-min EdDSA/RS256 access tokens with atomic family revocation on refresh replay. (`JWT alg=EdDSA/RS256; family_id revocation on duplicate token_hash lookup`)
- [HIGH · MASVS-RESILIENCE-1] **Android Key Attestation & Play Integrity checks** — Validate attestation certificate chain root against Google Hardware Attestation CA. (`Verify X.509 attestation extension securityLevel == TRUSTED_ENVIRONMENT / STRONGBOX`)
- [CRITICAL · MASVS-NETWORK-1] **Enforce TLS 1.3 and block cleartext traffic** — Block HTTP/WS globally via network_security_config.xml; enforce HTTPS/WSS. (`<base-config cleartextTrafficPermitted="false" />`)
- [HIGH · MASVS-NETWORK-2] **SPKI Certificate Pinning with backup pin** — Pin intermediate CA SPKI plus backup pin in OkHttp/Ktor engine to prevent MITM. (`CertificatePinner.Builder().add("api.domain", "sha256/PRIMARY", "sha256/BACKUP")`)
- [HIGH · MASVS-NETWORK-1] **Pass WebSocket JWT in header/subprotocol, never URL** — Use Authorization header or Sec-WebSocket-Protocol subprotocol on WSS upgrades. (`Sec-WebSocket-Protocol: bearer, <JWT>`)
- [CRITICAL · MASVS-AUTH-3] **Query-level RBAC scoping beyond route guards** — Append manager_id/employee_id predicates to every query to prevent IDOR leaks. (`WHERE (:isAdmin OR u.manager_id = :actorId)`)
- [HIGH · MASVS-CODE-2] **Idempotency keys on attendance & mission mutations** — Unique constraint deduplicates retries from poor mobile signal areas. (`INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`)
- [HIGH · MASVS-AUTH-1] **Tiered rate limiting on OTP, login, and WS frames** — Sliding-window limits per IP, mobile number, and userId in Redis. (`OTP: 3/15m per mobile · Login: 5/15m · WS PING: max 1 frame/3s`)
- [CRITICAL · MASVS-CRYPTO-2] **Isolate Weather, FCM, SMS & JWT secrets server-side** — Load keys strictly from environment/vault; zero secrets bundled in Android APK. (`WEATHER_API_KEY, JWT_PRIVATE_KEY_PEM, OTP_PEPPER, FCM_SA_JSON`)
- [CRITICAL · MASVS-RESILIENCE-2] **Anti-mock location & impossible-travel checks** — Combine client isMock flag with server-side implied-speed anomaly detection. (`IF is_mock_location OR implied_speed_kmh > 220 THEN sync_state = FLAGGED`)
- [HIGH · MASVS-CODE-2] **Server-authoritative weather & UTC timestamps** — Ignore client-supplied weather fields and stamp authoritative server UTC recorded_at_server. (`WeatherSnapshotService.captureForAttendance(lat, lng) inside DB transaction`)
- [HIGH · MASVS-CODE-2] **Server-side PostGIS ST_DWithin geofence enforcement** — Compute distance_from_target_m and within_geofence solely via PostGIS on Ktor. (`ST_DWithin(destination, ST_MakePoint(:lng, :lat)::geography, geofence_radius_m)`)
- [HIGH · MASVS-CODE-4] **Immutable append-only audit logs with PII redaction** — Revoke UPDATE/DELETE privileges on audit_logs; redact tokens, OTPs, and password hashes. (`REVOKE UPDATE, DELETE ON audit_logs FROM app_runtime_role;`)
- [MEDIUM · MASVS-PRIVACY-1] **Shift-bound tracking & location retention policy** — Stop Foreground Service immediately on check-out; archive/drop expired monthly partitions. (`DROP TABLE location_pings_YYYY_MM; (after cold archive)`)
- [MEDIUM · MASVS-PRIVACY-2] **Bilingual prominent background location disclosure** — Required Play Store policy screen explaining off-site shift tracking before permission prompt. (`In-app AR/EN disclosure dialog + persistent Foreground notification`)

---

## 9. Required Implementation Deliverables
1. Multi-module Android Kotlin + Jetpack Compose project structure (Clean Architecture + MVI/MVVM + Hilt/Koin + AR/EN RTL/LTR switching).
2. Ktor backend project with Exposed/SQL repositories, Flyway migrations implementing the full PostgreSQL/PostGIS DDL above, JWT/Argon2id/ECDSA plugins, WeatherSnapshotService, WebSocket Hub, and FCM HTTP v1 dispatcher.
3. Unit & integration tests covering OTP verification, biometric nonce replay rejection, refresh token family revocation, RBAC cross-team IDOR blocking, PostGIS geofence math, and offline weather check-in idempotency.
4. Docker Compose environment (PostgreSQL 16 + PostGIS 3.4, Redis, Ktor API) with `.env.example` documenting every secret (never hardcoded).