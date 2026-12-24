# FieldMission Firestore Security Spec (Username & Password Auth)

## Data Invariants
1. All workspace data reads and writes require a Firebase Auth session (`request.auth != null`), with role/status verification backed by `/fm_auth_links/{uid}`.
2. One-time initial `SUPER_ADMIN` bootstrap is locked atomically behind `/fm_public/status`: once `/fm_public/status` exists, no additional user can self-bootstrap as `SUPER_ADMIN`.
3. Self-registered users can only create their own `/fm_auth_links/{uid}` and `/fm_users/{userId}` documents with `role == 'EMPLOYEE'` and `status == 'PENDING_APPROVAL'`.
4. User PII (`email`, `mobileNumber`, names) in `/fm_users/{userId}` is readable only by the owning user, their assigned `DIRECT_MANAGER`, or `SUPER_ADMIN`.
5. `/fm_usernames/{username}` stores only non-PII synthetic auth handles (`<userId>@auth.fieldmission.local`) and forbids unauthenticated `list` queries to prevent enumeration.
6. Audit logs (`/fm_audit_logs/{logId}`) are strictly append-only (`update` and `delete` forbidden) and readable only by `SUPER_ADMIN`.
7. Every document ID path variable matches `^[a-zA-Z0-9_\-]+$` (or `^[a-z0-9._-]+$` for `/fm_usernames/{username}`) with bounded length.
8. Terminal mission statuses (`COMPLETED`, `CANCELLED`, `REJECTED`) cannot be modified by non-admin users.
9. Only `SUPER_ADMIN` can toggle `/fm_public/status.registrationEnabled`, and self-registration writes in `/fm_users`, `/fm_usernames`, and `/fm_auth_links` are denied when `registrationEnabled == false`.

## Dirty Dozen Payloads (Must All Return `PERMISSION_DENIED`)
1. Unauthenticated read on `/fm_users/u-admin-1`.
2. Authenticated employee reading another employee's `/fm_users/u-emp-2` (PII leak).
3. Unauthenticated `list` query on `/fm_usernames`.
4. Second user attempting to bootstrap `/fm_public/status` or non-admin attempting to update `/fm_public/status.registrationEnabled`.
5. Self-registered user setting `role: 'SUPER_ADMIN'` or `status: 'ACTIVE'` on create in `/fm_auth_links/{uid}`, or self-registering when `registrationEnabled == false`.
6. Employee updating their own `/fm_users/{userId}` with `role: 'SUPER_ADMIN'` (privilege escalation).
7. Shadow field injection (`isVerified: true`) on `/fm_users/{userId}` or `/fm_missions/{missionId}`.
8. Path ID poisoning (`1.5KB` document ID with invalid characters) on `/fm_missions/{missionId}`.
9. Non-admin deleting or updating an existing `/fm_audit_logs/{logId}` entry.
10. Employee reading `/fm_audit_logs` list.
11. Employee modifying a `COMPLETED` mission status back to `IN_PROGRESS`.
12. Password reset request submitted for a non-existent username.
