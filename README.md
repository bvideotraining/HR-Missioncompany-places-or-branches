# FieldMission — Field Operations & Weather-Verified Attendance

**FieldMission** is a full-stack, bilingual (**Arabic RTL / English LTR**) Progressive Web App (PWA) for managing field teams across Egypt, tracking live GPS positions and historical mission routes, verifying off-site attendance against real-time weather and shift schedules, and enforcing strict Role-Based Access Control (RBAC) backed by **Firebase Authentication** and **Cloud Firestore**.

Built with an explicit **free-tier-friendly Firestore architecture**, FieldMission keeps read/write costs minimal through lazy-loaded sub-documents, spatial weather caching, bounded real-time listeners that pause on hidden tabs, IndexedDB offline queuing, and device-local camera settings.

---

## Table of Contents

- [Key Features](#key-features)
- [Application Modules (Views)](#application-modules-views)
- [Architecture Overview](#architecture-overview)
- [Tech Stack](#tech-stack)
- [Roles, Permissions & RBAC](#roles-permissions--rbac)
- [Worker Categories](#worker-categories)
- [Firestore Database Schema & Cost Optimization](#firestore-database-schema--cost-optimization)
- [Security & Anti-Fraud Model](#security--anti-fraud-model)
- [Weather Verification & Spatial Cache](#weather-verification--spatial-cache)
- [Shift Compliance Engine (`Africa/Cairo`)](#shift-compliance-engine-africacairo)
- [Offline-First Queue & PWA Support](#offline-first-queue--pwa-support)
- [Site Proof Photo & Device Camera Auto-Detection](#site-proof-photo--device-camera-auto-detection)
- [Timeline Playback & Route Exports](#timeline-playback--route-exports)
- [API & WebSocket Reference](#api--websocket-reference)
- [Project Structure](#project-structure)
- [Getting Started & Deployment](#getting-started--deployment)
- [Environment Variables](#environment-variables)
- [Troubleshooting](#troubleshooting)

---

## Key Features

- **Full Bilingual UX (AR / EN)** — Instant runtime switching between Arabic (`dir="rtl"`, `IBM Plex Sans Arabic`) and English (`dir="ltr"`, `Plus Jakarta Sans`), persisted per user and in `localStorage`.
- **Egypt-Wide Geofencing & Bilingual Geocoding** — Validates all check-ins and mission coordinates within Egypt's bounding box, with bilingual street/city/landmark search (OpenStreetMap Nominatim + Photon + local Egypt hub fallback).
- **Real-Time Live Map & Mission Route Playback** — Interactive Leaflet map displaying live field positions, geofence rings, and full chronological GPS playback (`0.5x–10x`, Play/Pause/Spacebar, follow mode, GPX/CSV export).
- **Weather-Verified Off-Site Attendance** — Every check-in/check-out captures live Open-Meteo weather metrics (temperature, feels-like, humidity, wind, precipitation, WMO condition, and severe weather alerts) using a `~2.2 km` spatial cache.
- **Direct Server Verification (Zero Firestore Cost)** — `/v1/attendance/verify` validates Firebase ID tokens cryptographically against Google's public x509 certificates, stamps authoritative UTC server time, checks clock skew, flags impossible travel, and attaches cached weather without performing any Firestore reads or writes.
- **Camera-Only Capture & Device Auto-Detection** — Employees can capture compressed site proof photos directly from the camera with progressive `getUserMedia` fallback, native device camera fallback, and a dedicated **My Settings** page to auto-detect, select, and test cameras.
- **Self-Completing Mission Workflow** — Employees can advance and directly mark their own missions as `COMPLETED` (with optional closing note and GPS checkpoint) without waiting for manager sign-off, while terminal statuses remain locked against non-admin tampering.
- **Shift Compliance (`Africa/Cairo`)** — DST-safe evaluation for department-level and employee-level shift schedules (including overnight shifts, grace periods, `LATE`, `EARLY_LEAVE`, `OVERTIME`, `OFF_DAY`, and `UNSCHEDULED`).
- **Offline Outbox & Auto-Sync** — Failed check-ins/outs caused by network loss are stored in IndexedDB (`fieldmission_offline_outbox_v1`) with idempotency keys and automatically synced when connectivity returns.
- **Customizable White-Label Branding** — Super Admins can update the bilingual app name, slogan, logo, and theme palette (`#0F4C81` default) live across the sign-in screen and workspace via `/fm_public/branding`.
- **Excel Reports (`.xlsx`)** — Client-side styled Excel exports for both Attendance Ledgers and Registered Missions with `write-excel-file`.
- **Installable PWA** — Workbox service worker, standalone manifest, maskable icons, offline indicator, and in-app install button.

---

## Application Modules (Views)

| View ID | Name (EN / AR) | Description | Primary Access |
| :--- | :--- | :--- | :--- |
| `dashboard` | Executive Dashboard / لوحة القيادة التنفيذية | Zero-extra-read operational overview computed from already-loaded state (active staff, mission pipeline, shift compliance, weather alerts, flagged events). | Super Admin, Direct Manager, permitted reviewers |
| `map` | Live Map / الخريطة الحية | Real-time field staff positions on Leaflet + **Route Playback** mode for completed and active missions with timeline scrubbing, bearing cursor, geofence circle, manual GPS checkpoint logging, and GPX/CSV download. | Super Admin, Direct Manager, `TRACKING_LIVE_WS` / `TRACKING_TRAIL_VIEW` |
| `checkin` | Check-In & Weather / الحضور والطقس | Interactive map pin, GPS lock, shift compliance preview, live weather card, anomaly sandbox (Super Admin), Camera-Only site proof photo capture with quick camera switcher and link to **Camera Settings**, server verification, and offline queue fallback. | `ATTENDANCE_RECORD` / `ATTENDANCE_VIEW` |
| `missions` | Missions / المهام الميدانية | Create, assign, approve/reject, cancel, advance (`EN_ROUTE` → `ARRIVED` → `IN_PROGRESS`), and allow employees to directly **End Mission** (`COMPLETED`) with optional closing notes and GPS checkpoint. | `MISSIONS_CREATE` / `MISSIONS_APPROVE` / `MISSIONS_ADVANCE` |
| `missionsRegistered` | Missions Registered / المهام المسجلة | Tabular registry of all scoped missions with filtering, search, coordinates, live status correlation, and styled `.xlsx` export. | Super Admin, Direct Manager, permitted viewers |
| `attendance` | Attendance Ledger / سجل الحضور | Attendance log with date-range filtering, cursor pagination, anomaly/weather badges, lazy on-demand proof photo viewer, and styled `.xlsx` export. | `ATTENDANCE_VIEW` / `ATTENDANCE_REVIEW_FLAGGED` |
| `team` | Team & Policies / الفرق والسياسات | Approve/reject pending employee registrations, inspect direct reports, revoke bound devices/biometric keys, and review worker category policies. | Super Admin, Direct Manager, `USERS_APPROVE` / `CATEGORIES_EDIT` / `DEVICES_REVOKE` |
| `admin` | Administration / الإدارة | Manage users, custom roles & permission matrices, departments, job titles, registered branches/sites, shift schedules, password reset requests, registration toggle, directory sync, and live branding/theme settings. | Super Admin, `USERS_MANAGE` / `ROLES_MANAGE` |
| `audit` | Audit & Security / التدقيق والأمان | Immutable append-only audit log trail, notification inbox with mark-all-read, and security event inspection. | Super Admin, `AUDIT_LOGS_READ` |
| `blueprint` | Blueprint & API / المخطط والواجهة | In-app technical documentation for schema entities, API contracts, and system architecture. | Super Admin |
| `settings` | My Settings / إعداداتي | Personal account summary, language toggle, and **Device Camera Setup** (one-click Auto-Detect Cameras, camera/lens selection, Camera Only toggle, live preview test, and troubleshooting tips) stored locally with 0 Firestore cost. | **All active users** (Employee, Manager, Admin) |

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────┐
│                     Browser / Installable PWA                        │
│  React 19 + Vite 8 + Tailwind CSS v4 + Leaflet + Workbox SW          │
│                                                                      │
│  • State & RBAC resolver (src/permissions.ts)                        │
│  • Bilingual i18n RTL/LTR (src/i18n.ts)                              │
│  • Shift compliance engine in Africa/Cairo (src/shiftCompliance.ts)  │
│  • Device camera auto-detection (src/deviceCamera.ts → localStorage) │
│  • Offline attendance outbox (src/offlineQueue.ts → IndexedDB)       │
│  • Photo compression ≤ 88 KB data URL (src/photoProof.ts)            │
│  • Mission route playback & GPX/CSV (src/missionTrail.ts)            │
└──────────────────┬───────────────────────────┬───────────────────────┘
                   │                           │
    Firebase Auth  │                           │ HTTPS REST (/v1/*)
    & Firestore    │                           │ & WebSocket (/v1/tracking/live)
                   ▼                           ▼
┌──────────────────────────────┐  ┌────────────────────────────────────┐
│    Firebase Platform         │  │   Express Server (server.ts)       │
│                              │  │   Port 3000 + Vite middleware      │
│ • Auth: Email/Password       │  │                                    │
│   (synthetic username handle)│  │ • Zero-IAM Firebase ID token       │
│ • Cloud Firestore (20 colls) │  │   verifier (Google x509 certs)     │
│ • Strict RBAC firestore.rules│  │ • Authoritative UTC clock &        │
│   + immutable audit logs     │  │   anomaly checks (/v1/attendance/  │
│                              │  │   verify — 0 Firestore reads/writes│
└──────────────────────────────┘  │ • Open-Meteo weather proxy with    │
                                  │   ~2.2 km / 15-min spatial cache   │
                                  │ • Egypt geocoding proxy (Nominatim │
                                  │   + Photon + local fallback)       │
                                  └────────────────────────────────────┘
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React `19.0.1`, TypeScript `7.0.2`, Vite `8.3.0`, Tailwind CSS `4.3.3` (`@tailwindcss/vite`), Lucide React `0.546.0` |
| **Maps & Geospatial** | Leaflet `1.9.4`, OpenStreetMap Nominatim & Photon geocoding, custom Egypt bounds & Haversine utilities |
| **Backend** | Node.js, Express `4.21.2`, `ws` `8.23.4`, `tsx` `4.21.0`, `dotenv` `17.2.3` |
| **Auth & Database** | Firebase SDK `13.5.1` (Firebase Auth Email/Password + Cloud Firestore), `@firebase/eslint-plugin-security-rules` |
| **PWA & Offline** | `vite-plugin-pwa` `2.0.0` (Workbox `autoUpdate`), IndexedDB outbox with `localStorage` fallback |
| **Exports** | `write-excel-file` `4.1.23` (`.xlsx` reports), built-in GPX & CSV exporters |
| **External APIs** | [Open-Meteo](https://open-meteo.com/) (no API key required), OSM Nominatim, Photon |

---

## Roles, Permissions & RBAC

FieldMission supports **three built-in roles** plus **custom roles** (`fm_roles`) and **per-user permission overrides** (`customPermissions` on `fm_users`). Effective permissions are enforced both in the UI (`src/permissions.ts`) and strictly at the database layer (`firestore.rules`).

### Built-In Roles

- **`SUPER_ADMIN`** — Full system access, initial bootstrap owner, user/role/department/branch/shift/branding management, registration toggle, password reset resolution, and read access to immutable audit logs.
- **`DIRECT_MANAGER`** — Manages direct reports (`managerId == actor.id`), approves/rejects pending employees and missions, views live tracking and route trails for their team, reviews flagged attendance, and revokes team devices.
- **`EMPLOYEE`** — Records weather-verified check-in/check-out, views own attendance and missions, advances and completes own assigned missions, manages personal device camera settings, and revokes own device if needed.

### Permission Catalog

| Code | Domain | Purpose |
| :--- | :--- | :--- |
| `USERS_APPROVE` | Users | Approve or reject pending employee registrations |
| `USERS_MANAGE` | Users | Create, edit, suspend, or archive user accounts |
| `ROLES_MANAGE` | RBAC | Create/edit custom roles and permission bindings |
| `CATEGORIES_EDIT` | Policies | Update worker category tracking/proof policies |
| `ATTENDANCE_RECORD` | Attendance | Submit check-in and check-out events |
| `ATTENDANCE_VIEW` | Attendance | View scoped attendance records |
| `ATTENDANCE_REVIEW_FLAGGED` | Attendance | Review anomaly-flagged check-in events |
| `MISSIONS_CREATE` | Missions | Create and assign field missions |
| `MISSIONS_APPROVE` | Missions | Approve, reject, or cancel missions |
| `MISSIONS_ADVANCE` | Missions | Advance mission lifecycle & mark `COMPLETED` |
| `TRACKING_LIVE_WS` | Tracking | Subscribe to live position updates |
| `TRACKING_TRAIL_VIEW` | Tracking | View mission GPS route history playback |
| `DEVICES_REVOKE` | Security | Revoke bound devices and biometric keys |
| `AUDIT_LOGS_READ` | Security | Read append-only audit logs |

---

## Worker Categories

Each employee is assigned a worker category policy stored in `/fm_categories/{categoryCode}` controlling ping frequency, geofencing, and proof requirements:

| Code | Purpose | Configurable Policy Fields |
| :--- | :--- | :--- |
| `DRIVER` | Drivers & fleet transport | `movingPingIntervalSec`, `stationaryPingIntervalSec`, `requireGeofenceCheckin`, `requirePhotoProof`, `requireWeatherSnapshot`, `defaultGeofenceM`, `colorHex` |
| `ADMIN_REP` | Administrative representatives | Same policy controls |
| `PROCUREMENT` | Field procurement officers | Same policy controls |
| `FIELD_LABOR` | On-site labor & technicians | Same policy controls |
| `WHITE_COLLAR` | Office / hybrid staff on off-site visits | Same policy controls |

---

## Firestore Database Schema & Cost Optimization

All collections are validated by `firestore.rules` and defined in `firebase-blueprint.json`.

### Collections (20)

| Collection | Description |
| :--- | :--- |
| `/fm_public/{docId}` | Non-PII singletons: `status` (initialization lock + `registrationEnabled`) and `branding` (white-label name, slogan, logo, colors). |
| `/fm_usernames/{username}` | Username → synthetic auth handle lookup (`<userId>@auth.fieldmission.local`). Single-doc `get` only; `list` disabled to prevent enumeration. |
| `/fm_password_resets/{requestId}` | Admin-reviewed password reset tickets submitted by username (`OPEN` / `RESOLVED`). |
| `/fm_auth_links/{uid}` | Maps Firebase Auth UID → application `userId`, `role`, and `status` for rule-level RBAC. |
| `/fm_meta/{docId}` | One-time seeding flag and monotonic counters (`nextAuditId`, `nextMissionSeq`). |
| `/fm_categories/{categoryCode}` | Worker category tracking and proof policies. |
| `/fm_permissions/{permId}` | Atomic RBAC permission definitions. |
| `/fm_roles/{roleId}` | Built-in and custom roles with bounded permission bindings (`≤ 60`). |
| `/fm_users/{userId}` | User profiles, RBAC roles, department/job title links, manager assignment, and device binding (PII isolated). |
| `/fm_missions/{missionId}` | Field missions with Egypt destination coordinates, geofence radius, priority, status, and bounded history (`≤ 50` entries). |
| `/fm_branches/{branchId}` | Registered HQ, branches, warehouses, sites, and projects in Egypt. |
| `/fm_departments/{deptId}` | Organization departments with optional head manager link. |
| `/fm_job_titles/{titleId}` | Standardized bilingual job titles optionally linked to departments. |
| `/fm_shift_schedules/{shiftId}` | Department- or employee-specific shift definitions (`startTime`, `endTime`, `gracePeriodMin`, `workingDays`, `isOvernight`). |
| `/fm_attendance/{attendanceId}` | Check-in/check-out records with coordinates, weather snapshot, shift compliance fields, clock skew, and anomaly flags (`≤ 8`). |
| `/fm_attendance_photos/{attendanceId}` | **Isolated compressed JPEG proof photos** (`≤ 90,000` chars data URL), fetched **lazily on demand**. |
| `/fm_live_positions/{employeeId}` | Latest single telemetry point per employee (overwritten in place to avoid unbounded growth). |
| `/fm_mission_trails/{missionId}` | **Compact GPS route breadcrumb trail** (`≤ 250` points per mission), fetched **lazily on Route Playback**. |
| `/fm_notifications/{notifId}` | Bilingual operational and approval notifications. |
| `/fm_audit_logs/{logId}` | Strictly append-only audit trail (`update` and `delete` forbidden; `SUPER_ADMIN` read only). |

### Firestore Cost-Control Strategies

| Strategy | Impact |
| :--- | :--- |
| **Isolated Proof Photos** (`/fm_attendance_photos`) | Attendance ledger list queries never download image payloads; photos load only when clicked. |
| **Lazy Route Trails** (`/fm_mission_trails`) | One compact document per mission (`≤ 250` points), loaded only when opening Route Playback. |
| **Single-Doc Live Positions** (`/fm_live_positions`) | Latest location overwrites one document per employee instead of inserting an endless stream of pings. |
| **Visibility-Aware Listeners** | Operational `onSnapshot` listeners (`fm_live_positions`, `fm_missions`, `fm_notifications`) automatically pause when the browser tab is hidden or the stream is paused. |
| **Zero-Read Executive Dashboard** | Computes all KPIs and breakdowns entirely from already-loaded state. |
| **Zero-Read Server Check-In Verification** | `/v1/attendance/verify` verifies Firebase ID tokens using cached Google public certs and returns time + weather + anomalies with 0 Firestore operations. |
| **Slice Refresh (`refreshAttendanceSlice`)** | Refreshes only attendance records after check-in/out or offline sync instead of reloading the entire workspace. |
| **Device-Local Preferences** | Camera device ID, preferred lens, Camera Only toggle, and locale live in `localStorage` (0 Firestore reads/writes). |

---

## Security & Anti-Fraud Model

Defined in `security_spec.md` and enforced in `firestore.rules`:

- **Auth-Gated Workspace**: All workspace reads and writes require `request.auth != null`, with role/status backed by `/fm_auth_links/{uid}`.
- **Atomic First-Run Lock**: Initial `SUPER_ADMIN` bootstrap locks atomically behind `/fm_public/status`. Once created, no other user can self-bootstrap as `SUPER_ADMIN`.
- **Restricted Self-Registration**: Respects `/fm_public/status.registrationEnabled`. New self-registrations are forced to `role: 'EMPLOYEE'` and `status: 'PENDING_APPROVAL'`.
- **PII Isolation**: `/fm_users/{userId}` is readable only by the owning user, their assigned `DIRECT_MANAGER`, or `SUPER_ADMIN`.
- **No Username Enumeration**: `/fm_usernames/{username}` forbids unauthenticated `list` queries and stores only synthetic non-PII auth handles.
- **Immutable Audit Logs**: `/fm_audit_logs` rejects all `update` and `delete` operations and restricts reads to `SUPER_ADMIN`.
- **Terminal Mission Lock**: Non-admins cannot mutate missions already in `COMPLETED`, `CANCELLED`, or `REJECTED` status.
- **Document ID Hardening**: Path variables are validated against `^[a-zA-Z0-9_\-]+$` (or `^[a-z0-9._-]+$` for usernames) with bounded lengths.
- **Attendance Anomaly Detection**: Flags `CLOCK_SKEW` (`> 120s`), `LOW_GPS_ACCURACY` (`> 150m`), `MOCK_LOCATION`, `IMPOSSIBLE_TRAVEL` (`> 160 km/h` between points `> 2 km` apart within 24h), and `WEATHER_UNVERIFIED`.
- **Rate Limiting**: Login, registration, and password reset endpoints apply sliding-window rate limits in `server.ts`.

---

## Weather Verification & Spatial Cache

Implemented in `server/weather.ts`:

- **Provider**: [Open-Meteo](https://open-meteo.com/) (`temperature_2m`, `apparent_temperature`, `relative_humidity_2m`, `wind_speed_10m`, `precipitation`, `weather_code`), timezone `Africa/Cairo`.
- **Spatial Grid**: Coordinates rounded to `0.02°` (`~2.2 km × 2.2 km` grid cell key `lat:lng`).
- **Cache TTL**: `15 minutes` in memory (`5 minutes` for fallback entries if outbound network is unreachable).
- **Severe Weather Thresholds**:
  - Temperature `≥ 42 °C` or `≤ 2 °C`
  - Wind speed `≥ 45 km/h`
  - Precipitation `≥ 10 mm`
- **Bilingual WMO Mapping**: Maps all standard WMO codes (`CLEAR`, `PARTLY_CLOUDY`, `OVERCAST`, `FOG`, `DRIZZLE`, `RAIN`, `FREEZING_RAIN`, `SNOW`, `SHOWERS`, `THUNDERSTORM`) into Arabic and English.

---

## Shift Compliance Engine (`Africa/Cairo`)

Implemented in `src/shiftCompliance.ts`:

- Uses `Intl.DateTimeFormat` with `timeZone: 'Africa/Cairo'` so weekday and minute-of-day calculations stay accurate across Egypt DST transitions.
- Priority order when resolving an employee's shift:
  1. Active **employee-specific** shift (`targetType === 'EMPLOYEE'`)
  2. Active **department** shift (`targetType === 'DEPARTMENT'`)
- Supports **overnight shifts** (e.g., `22:00 → 06:00`), configurable **grace period** minutes, and custom working days (`SUN..SAT`).
- Statuses produced: `ON_TIME`, `LATE` (with `lateMinutes`), `EARLY_LEAVE` (with `earlyLeaveMinutes`), `OVERTIME` (`≥ 15 min` past shift end, with `overtimeMinutes`), `OFF_DAY`, and `UNSCHEDULED`.

---

## Offline-First Queue & PWA Support

- **Service Worker (`vite-plugin-pwa`)**: Auto-updating Workbox service worker precaching app assets (`js`, `css`, `html`, `ico`, `png`, `svg`, `woff`, `woff2`) and runtime-caching Google Fonts (`CacheFirst`, 1 year).
- **Attendance Outbox (`src/offlineQueue.ts`)**: Stores queued check-in/out payloads (including optional compressed photo proof and idempotency keys) in IndexedDB database `fieldmission_offline_outbox_v1` (store `attendance_queue`), with automatic `localStorage` fallback.
- **Auto-Sync (`src/offlineSync.ts`)**: Listens for browser `online` events and automatically flushes queued events without creating duplicates.
- **Offline Indicator (`src/components/OfflineIndicator.tsx`)**: Displays connection status, pending queue count, and a manual **Sync Now** trigger.

---

## Site Proof Photo & Device Camera Auto-Detection

Implemented across `src/deviceCamera.ts`, `src/photoProof.ts`, `src/components/UserSettingsView.tsx`, and `src/components/CheckInWeatherView.tsx`:

- **Camera Only Mode**: Enabled by default (`fm_camera_only` synced with `fm_device_camera_prefs_v1`). Users can toggle it off if file upload is permitted.
- **Progressive `getUserMedia` Fallback**: Avoids brittle resolution/facing errors across laptops, USB webcams, and mobile browsers by trying:
  1. Preferred exact `deviceId` (if selected in **My Settings**)
  2. Ideal `facingMode` (`environment` or `user`)
  3. Bare `{ video: true, audio: false }` fallback
- **Clear Diagnostic Errors**: Distinguishes `NotAllowedError` (blocked permission), `NotReadableError` / `TrackStartError` (camera busy in Zoom/Teams/Meet/another tab), `NotFoundError` (no connected camera), and `OverconstrainedError`.
- **Native Camera Fallback**: Error overlay includes an **Open Device Camera** button (`<input type="file" accept="image/*" capture="environment">`) for environments where inline iframes restrict `getUserMedia`.
- **Employee-Accessible My Settings**: Every active user can run **Auto-Detect Cameras**, choose a specific camera or Automatic mode, pick default lens (**Rear** / **Front**), toggle **Camera Only**, and run a live **Test Camera** preview.
- **Automatic Photo Compression**: Converts source images (`≤ 10 MB`, JPEG/PNG/WebP) to JPEG stepping through dimensions (`720 → 600 → 480 → 360px`) and quality (`0.68 → 0.56 → 0.46 → 0.36`) to stay under `88,000` data-URL characters for lightweight storage in `/fm_attendance_photos`.
- **Iframe Permissions (`metadata.json`)**: Requests `["geolocation", "camera"]`.

---

## Timeline Playback & Route Exports

Implemented in `src/missionTrail.ts` and `src/components/LiveMapView.tsx`:

- Merges stored GPS breadcrumbs from `/fm_mission_trails/{missionId}` with linked attendance `CHECK_IN` / `CHECK_OUT` events, deduplicates nearby points (`< 1s` & `< 2m`), sorts chronologically, and computes cumulative distance and bearing.
- Interactive playback controls:
  - Play / Pause (`Space` shortcut)
  - Timeline scrubber bar
  - Speed selector (`0.5x`, `1x`, `2x`, `5x`, `10x`)
  - Follow-camera toggle
  - Animated directional bearing cursor + completed vs remaining route styling + mission geofence circle
  - Manual **Log GPS Point** button for active missions
- **Exports**: Download any mission's route history directly as **GPX** (`.gpx`) or **CSV** (`.csv`).

---

## API & WebSocket Reference

All server routes are defined in `server.ts` and served on port `3000`.

### Public & Utility Endpoints
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/v1/health` | Service status, telemetry flag, weather cache cell count, WS client count, UTC time. |
| `GET` | `/v1/sites` | Preset Cairo/Egypt site locations with geofence radii. |
| `GET` | `/v1/weather/live?lat=&lng=` | Cached Open-Meteo weather snapshot for any coordinate. |
| `GET` | `/v1/geo/search?q=&lang=` | Bilingual Egypt geocoding search (Nominatim + Photon + local fallback). |
| `GET` | `/v1/geo/reverse?lat=&lng=` | Reverse geocoding lookup returning Arabic & English labels. |

### Firebase-Authenticated Verification Endpoint
| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/v1/attendance/verify` | Verifies Firebase ID token (`Authorization: Bearer <idToken>`), validates Egypt bounds, computes authoritative UTC time, clock skew, anomaly flags, and cached weather. **Zero Firestore reads/writes.** |

### Server-Side Session / Legacy REST API (`/v1/*`)
| Group | Endpoints |
| :--- | :--- |
| **Auth** | `GET /v1/auth/status`, `GET /v1/auth/managers`, `POST /v1/auth/bootstrap-admin`, `POST /v1/auth/login`, `POST /v1/auth/logout`, `GET /v1/auth/me`, `POST /v1/auth/register`, `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password`, `POST /v1/auth/register/otp/request`, `POST /v1/auth/biometric/challenge` |
| **Workspace & Users** | `GET /v1/bootstrap`, `PATCH /v1/users/me/locale`, `GET /v1/worker-categories`, `PATCH /v1/worker-categories/:code`, `POST /v1/users/:userId/approve`, `POST /v1/users/:userId/reject`, `DELETE /v1/devices/:deviceId` |
| **Operations** | `GET /v1/attendance`, `POST /v1/attendance/check-in`, `POST /v1/attendance/check-out`, `POST /v1/missions`, `PATCH /v1/missions/:missionId/status`, `GET /v1/missions/:missionId/trail`, `POST /v1/tracking/pings/batch`, `POST /v1/tracking/simulation/toggle` |
| **Notifications** | `GET /v1/notifications`, `POST /v1/notifications/:id/read` |
| **Administration** | `GET /v1/admin/roles`, `POST/PATCH/DELETE /v1/admin/users`, `POST/PATCH/DELETE /v1/admin/roles`, `POST/PATCH/DELETE /v1/admin/permissions`, `GET /v1/admin/audit-logs` |
| **WebSocket** | `WS /v1/tracking/live` — Role-scoped live tracking and notification broadcasts. |

---

## Project Structure

```text
.
├── .env.example                     # Environment variable template
├── firebase-applet-config.json      # Firebase project & Firestore DB configuration
├── firebase-blueprint.json          # Schema blueprint for all 20 Firestore collections
├── firestore.rules                  # Production Firestore security & RBAC rules
├── security_spec.md                 # Security invariants & Dirty Dozen test matrix
├── metadata.json                    # App metadata & iframe permissions (geolocation, camera)
├── index.html                       # HTML entry point, fonts, meta & OpenGraph tags
├── package.json                     # Dependencies and npm scripts
├── vite.config.ts                   # Vite + Tailwind v4 + VitePWA (Workbox) config
├── server.ts                        # Express API, WebSocket server, ID token verifier & Vite mount
├── server/
│   ├── auth.ts                      # Password hashing, session & token helpers
│   ├── store.ts                     # Server state loader & Cairo site presets
│   └── weather.ts                   # Open-Meteo client with 2.2 km / 15-min spatial cache
└── src/
    ├── main.tsx                     # React root mount
    ├── index.css                    # Global Tailwind v4 styles
    ├── App.tsx                      # App shell, Auth gate, sidebar, live listeners & routing
    ├── api.ts                       # API helpers & UUID generator
    ├── branding.ts                  # Live theme & white-label branding utilities
    ├── deviceCamera.ts              # Camera auto-detection, fallback opener & localStorage prefs
    ├── egyptGeo.ts                  # Egypt bounding box, place labels & local place search
    ├── exportAttendanceXlsx.ts      # Styled Excel export for attendance ledger
    ├── exportMissionsXlsx.ts        # Styled Excel export for registered missions
    ├── firebase.ts                  # Firebase Auth & Firestore SDK initialization
    ├── firestoreErrors.ts           # Firestore error formatting helper
    ├── firestoreRepo.ts             # All Firestore CRUD, batching, slice refresh & listeners
    ├── i18n.ts                      # Bilingual AR/EN labels & Africa/Cairo formatters
    ├── missionTrail.ts              # Route timeline builder, interpolation & GPX/CSV exports
    ├── offlineQueue.ts              # IndexedDB offline attendance outbox (+ localStorage fallback)
    ├── offlineSync.ts               # Idempotent background queue flusher
    ├── permissions.ts               # RBAC permission resolver & view access guards
    ├── photoProof.ts                # Client-side image compression (≤ 88 KB data URL)
    ├── seedData.ts                  # Default departments & job titles
    ├── shiftCompliance.ts           # DST-safe Africa/Cairo shift evaluation engine
    ├── types.ts                     # Shared TypeScript interfaces & enums
    └── components/
        ├── AdminSectionView.tsx     # Users, roles, permissions, branches, shifts, depts, titles
        ├── AttendanceLedgerView.tsx # Paginated attendance table, filters, photo viewer & XLSX
        ├── AuditSecurityView.tsx    # Append-only audit logs & notifications inbox
        ├── AuthScreen.tsx           # First-run setup, sign-in, self-register & password reset
        ├── BlueprintApiView.tsx     # In-app architecture & API reference
        ├── BrandingSettingsPanel.tsx# Live white-label branding editor
        ├── CheckInWeatherView.tsx   # Check-in/out map, weather, camera capture & anomaly tools
        ├── EgyptMapSearchBar.tsx    # Bilingual Egypt place search bar
        ├── ErrorBoundary.tsx        # React error boundary
        ├── ExecutiveDashboardView.tsx # Zero-extra-read KPI & compliance dashboard
        ├── LiveMapView.tsx          # Live Leaflet map + full Mission Route Playback
        ├── MissionsRegisteredView.tsx # Missions registry table & XLSX export
        ├── MissionsView.tsx         # Mission lifecycle CRUD, approvals & employee End Mission
        ├── OfflineIndicator.tsx     # Online/offline banner & manual sync button
        ├── PWAInstallButton.tsx     # In-app PWA install prompt
        ├── TeamPoliciesView.tsx     # Approvals, devices & worker category policies
        └── UserSettingsView.tsx     # Employee-accessible camera auto-detection & preferences
```

---

## Getting Started & Deployment

### Prerequisites

- Node.js `20+` (or Bun)
- A Firebase project with **Email/Password Authentication** and **Cloud Firestore** enabled

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in the required values (see [Environment Variables](#environment-variables)). Ensure `firebase-applet-config.json` points to your Firebase project and Firestore database ID.

### 3. Deploy Firestore Security Rules

Deploy `firestore.rules` to your Firestore database before running in production. Verify rules first with ESLint (`@firebase/eslint-plugin-security-rules`) if you modify them.

### 4. Run Locally (Development)

```bash
npm run dev
```

This starts `server.ts` via `tsx` on **port `3000`** with Vite middleware mounted.

### 5. First-Run Setup

On a fresh database, open the app in your browser to complete the **one-time Super Admin setup screen** (creates the initial `SUPER_ADMIN` account and atomically locks `/fm_public/status`). After initialization, new users can register (if registration is enabled in **Administration**) and start as `EMPLOYEE` with `PENDING_APPROVAL` status until approved by their Direct Manager or Super Admin.

### 6. Type-Check & Production Build

```bash
npm run lint    # tsc --noEmit
npm run build   # vite build -> dist/
npm start       # tsx server.ts (serves built SPA + API + WS)
```

---

## Environment Variables

Defined in `.env.example` (never commit secrets):

| Variable | Required | Description |
| :--- | :---: | :--- |
| `PORT` | No | Server port (defaults to `3000`). |
| `APP_URL` | Optional | Public URL where the app is hosted (for self-referential links/callbacks). |
| `GEMINI_API_KEY` | Optional | Reserved for optional server-side Gemini features if enabled. |
| `SUPER_ADMIN_PASSWORD` | Optional | Optional server-side password override for the initial `SUPER_ADMIN` account on the legacy REST auth flow. Leave blank to use the interactive first-run setup screen. |

---

## Troubleshooting

- **Camera permission denied**: Allow camera access from the browser's address bar lock icon and reload. If running inside an embedded preview iframe that blocks live video, click **Open Device Camera** in the error dialog to capture directly via the OS camera.
- **"No available camera found or it is currently in use"**:
  1. Close other apps or tabs using the camera (Zoom, Microsoft Teams, Google Meet, OBS, etc.).
  2. Open **My Settings** (`settings` in the sidebar) → click **Auto-Detect Cameras**.
  3. Select your camera (or **Automatic**) and verify using **Test Camera**.
  4. On Windows/macOS, confirm browser camera access is enabled in OS privacy settings.
- **GPS fallback coordinates shown**: Allow location permissions in the browser or manually drag/click on the map in **Check-In & Weather** to pick a verified coordinate inside Egypt.
- **Offline check-ins not appearing immediately**: Check the **Offline Indicator** banner; queued events automatically flush once the browser goes back online, or click **Sync Now**.
- **Keeping Firestore usage low**: Pause the live stream toggle on the Live Map / Dashboard when idle (hidden tabs automatically pause operational listeners), and keep **Proof Photos** and **Route Trails** lazy-loaded.

---

## License

Private operational software — configure licensing according to your organization's policy before publishing publicly.
