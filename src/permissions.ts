import type { PermissionRecord, RoleDefinition, UserRecord } from './types';

export type PermissionCode =
  | 'USERS_APPROVE'
  | 'USERS_MANAGE'
  | 'ROLES_MANAGE'
  | 'CATEGORIES_EDIT'
  | 'ATTENDANCE_RECORD'
  | 'ATTENDANCE_VIEW'
  | 'ATTENDANCE_REVIEW_FLAGGED'
  | 'MISSIONS_CREATE'
  | 'MISSIONS_APPROVE'
  | 'MISSIONS_ADVANCE'
  | 'TRACKING_LIVE_WS'
  | 'TRACKING_TRAIL_VIEW'
  | 'DEVICES_REVOKE'
  | 'AUDIT_LOGS_READ';

export type NavViewId =
  | 'dashboard'
  | 'map'
  | 'checkin'
  | 'missions'
  | 'missionsRegistered'
  | 'attendance'
  | 'team'
  | 'admin'
  | 'audit'
  | 'blueprint'
  | 'settings';

const BUILTIN_FALLBACK_PERMISSIONS: Record<string, PermissionCode[]> = {
  SUPER_ADMIN: [
    'USERS_APPROVE',
    'USERS_MANAGE',
    'ROLES_MANAGE',
    'CATEGORIES_EDIT',
    'ATTENDANCE_RECORD',
    'ATTENDANCE_VIEW',
    'ATTENDANCE_REVIEW_FLAGGED',
    'MISSIONS_CREATE',
    'MISSIONS_APPROVE',
    'MISSIONS_ADVANCE',
    'TRACKING_LIVE_WS',
    'TRACKING_TRAIL_VIEW',
    'DEVICES_REVOKE',
    'AUDIT_LOGS_READ',
  ],
  DIRECT_MANAGER: [
    'USERS_APPROVE',
    'ATTENDANCE_RECORD',
    'ATTENDANCE_VIEW',
    'ATTENDANCE_REVIEW_FLAGGED',
    'MISSIONS_CREATE',
    'MISSIONS_APPROVE',
    'MISSIONS_ADVANCE',
    'TRACKING_LIVE_WS',
    'TRACKING_TRAIL_VIEW',
    'DEVICES_REVOKE',
  ],
  EMPLOYEE: ['ATTENDANCE_RECORD', 'ATTENDANCE_VIEW', 'MISSIONS_ADVANCE'],
};

/**
 * Computes the effective set of permission codes for a user from:
 * 1) Their role bindings stored in fm_roles (supporting custom roles)
 * 2) Per-user customPermissions overrides stored in fm_users
 * Falls back cleanly to built-in defaults if roles/permissions are still loading.
 */
export function resolveEffectivePermissions(
  user: UserRecord | null | undefined,
  roles: RoleDefinition[] = [],
  permissions: PermissionRecord[] = []
): Set<string> {
  const granted = new Set<string>();
  if (!user || user.status !== 'ACTIVE') {
    return granted;
  }

  // Super Admin always retains full capability set to prevent lockouts
  if (user.role === 'SUPER_ADMIN') {
    for (const code of BUILTIN_FALLBACK_PERMISSIONS.SUPER_ADMIN) {
      granted.add(code);
    }
    for (const p of permissions) {
      granted.add(p.code);
    }
    return granted;
  }

  const permIdToCode = new Map<string, string>();
  for (const p of permissions) {
    permIdToCode.set(p.id, p.code);
    permIdToCode.set(p.code, p.code);
  }

  const matchedRole = roles.find((r) => r.code === user.role);
  if (matchedRole && matchedRole.permissions.length > 0) {
    for (const binding of matchedRole.permissions) {
      const code = permIdToCode.get(binding.permissionId);
      if (code) {
        granted.add(code);
      }
    }
  } else {
    const fallback = BUILTIN_FALLBACK_PERMISSIONS[user.role] ?? BUILTIN_FALLBACK_PERMISSIONS.EMPLOYEE;
    for (const code of fallback) {
      granted.add(code);
    }
  }

  if (Array.isArray(user.customPermissions)) {
    for (const permRef of user.customPermissions) {
      const code = permIdToCode.get(permRef) ?? permRef;
      if (code) {
        granted.add(code);
      }
    }
  }

  return granted;
}

export function hasPermission(
  effectivePerms: Set<string>,
  code: PermissionCode
): boolean {
  return effectivePerms.has(code);
}

export function canAccessAdminSection(
  user: UserRecord | null | undefined,
  effectivePerms: Set<string>
): boolean {
  if (!user || user.status !== 'ACTIVE') return false;
  return (
    user.role === 'SUPER_ADMIN' ||
    effectivePerms.has('USERS_MANAGE') ||
    effectivePerms.has('ROLES_MANAGE')
  );
}

export function canAccessAuditSection(
  user: UserRecord | null | undefined,
  effectivePerms: Set<string>
): boolean {
  if (!user || user.status !== 'ACTIVE') return false;
  return user.role === 'SUPER_ADMIN' || effectivePerms.has('AUDIT_LOGS_READ');
}

export function canAccessTeamSection(
  user: UserRecord | null | undefined,
  effectivePerms: Set<string>
): boolean {
  if (!user || user.status !== 'ACTIVE') return false;
  return (
    user.role === 'SUPER_ADMIN' ||
    user.role === 'DIRECT_MANAGER' ||
    effectivePerms.has('USERS_APPROVE') ||
    effectivePerms.has('CATEGORIES_EDIT') ||
    effectivePerms.has('DEVICES_REVOKE')
  );
}

export function canAccessNavView(
  view: NavViewId,
  user: UserRecord | null | undefined,
  effectivePerms: Set<string>
): boolean {
  if (!user || user.status !== 'ACTIVE') return false;
  switch (view) {
    case 'dashboard':
      return (
        user.role === 'SUPER_ADMIN' ||
        user.role === 'DIRECT_MANAGER' ||
        effectivePerms.has('ATTENDANCE_REVIEW_FLAGGED') ||
        effectivePerms.has('MISSIONS_APPROVE') ||
        effectivePerms.has('AUDIT_LOGS_READ')
      );
    case 'checkin':
      return effectivePerms.has('ATTENDANCE_RECORD') || effectivePerms.has('ATTENDANCE_VIEW');
    case 'map':
      return (
        user.role === 'SUPER_ADMIN' ||
        user.role === 'DIRECT_MANAGER' ||
        effectivePerms.has('TRACKING_LIVE_WS') ||
        effectivePerms.has('TRACKING_TRAIL_VIEW')
      );
    case 'missions':
      return (
        effectivePerms.has('MISSIONS_CREATE') ||
        effectivePerms.has('MISSIONS_APPROVE') ||
        effectivePerms.has('MISSIONS_ADVANCE')
      );
    case 'missionsRegistered':
      return (
        user.role === 'SUPER_ADMIN' ||
        user.role === 'DIRECT_MANAGER' ||
        effectivePerms.has('MISSIONS_CREATE') ||
        effectivePerms.has('MISSIONS_APPROVE') ||
        effectivePerms.has('ATTENDANCE_VIEW')
      );
    case 'attendance':
      return (
        effectivePerms.has('ATTENDANCE_VIEW') ||
        effectivePerms.has('ATTENDANCE_REVIEW_FLAGGED')
      );
    case 'team':
      return canAccessTeamSection(user, effectivePerms);
    case 'admin':
      return canAccessAdminSection(user, effectivePerms);
    case 'audit':
      return canAccessAuditSection(user, effectivePerms);
    case 'blueprint':
      return user.role === 'SUPER_ADMIN';
    case 'settings':
      return true;
    default:
      return false;
  }
}

export function getDefaultNavView(
  user: UserRecord | null | undefined,
  effectivePerms: Set<string>
): NavViewId {
  if (canAccessNavView('dashboard', user, effectivePerms)) return 'dashboard';
  if (canAccessNavView('map', user, effectivePerms)) return 'map';
  if (canAccessNavView('checkin', user, effectivePerms)) return 'checkin';
  if (canAccessNavView('missions', user, effectivePerms)) return 'missions';
  return 'attendance';
}
