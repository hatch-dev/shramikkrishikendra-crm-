import { SetMetadata } from '@nestjs/common';

/**
 * Permission catalogue. Roles are bundles of these keys (stored per role in the database), so new
 * roles can be added later without code changes. This release ships only the Super administrator.
 */
export const PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',
  CUSTOMERS_VIEW: 'customers.view',
  CUSTOMERS_EDIT: 'customers.edit',
  CUSTOMERS_NOTES: 'customers.notes',
  CUSTOMERS_TAGS: 'customers.tags',
  CUSTOMERS_ARCHIVE: 'customers.archive',
  CUSTOMERS_MERGE: 'customers.merge',
  CUSTOMERS_CONSENT: 'customers.consent',
  ORDERS_VIEW: 'orders.view',
  PRODUCTS_VIEW: 'products.view',
  IMPORT_RUN: 'import.run',
  SYNC_CONTROL: 'sync.control',
  SEGMENTS_EDIT: 'segments.edit',
  CALENDAR_EDIT: 'calendar.edit',
  CALENDAR_APPROVE: 'calendar.approve',
  LISTS_EDIT: 'lists.edit',
  CAMPAIGNS_PREPARE: 'campaigns.prepare',
  CAMPAIGNS_APPROVE: 'campaigns.approve',
  CAMPAIGNS_CANCEL: 'campaigns.cancel',
  COMPLIANCE_MANAGE: 'compliance.manage',
  REPORTS_VIEW: 'reports.view',
  DATA_EXPORT: 'data.export',
  USERS_MANAGE: 'users.manage',
  SETTINGS_MANAGE: 'settings.manage',
  AUDIT_VIEW: 'audit.view',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSIONS = Object.values(PERMISSIONS) as Permission[];

export const SUPER_ADMIN_ROLE = { key: 'super_admin', name: 'Super administrator' };

/**
 * Proposed matrix for later roles (requirements PDF, "Roles and permissions"; needs client
 * sign-off Q1–Q4). Shown read-only in Users › Roles; not assignable in this release.
 */
export const PROPOSED_ROLE_MATRIX: { permission: string; superAdmin: string; manager: string; marketing: string; sales: string; toConfirm?: string[] }[] = [
  { permission: 'Dashboard', superAdmin: 'All', manager: 'All', marketing: 'Customer + campaign', sales: 'Assigned only' },
  { permission: 'View customers', superAdmin: 'All', manager: 'All', marketing: 'All (read-only)', sales: 'Assigned only' },
  { permission: 'Create / edit customers', superAdmin: 'Yes', manager: 'Yes', marketing: 'No', sales: 'Assigned (to confirm)', toConfirm: ['sales'] },
  { permission: 'Notes and tags', superAdmin: 'Yes', manager: 'Yes', marketing: 'Tags', sales: 'Notes on assigned' },
  { permission: 'Archive customers', superAdmin: 'Yes', manager: 'Yes', marketing: 'No', sales: 'No' },
  { permission: 'Merge duplicates', superAdmin: 'Yes', manager: 'Yes', marketing: 'No', sales: 'No' },
  { permission: 'Import Excel / CSV', superAdmin: 'Yes', manager: 'To confirm', marketing: 'No', sales: 'No', toConfirm: ['manager'] },
  { permission: 'WooCommerce sync controls', superAdmin: 'Yes', manager: 'No', marketing: 'No', sales: 'No' },
  { permission: 'Build segments, edit lists', superAdmin: 'Yes', manager: 'Yes', marketing: 'Yes', sales: 'No' },
  { permission: 'Edit crop calendar', superAdmin: 'Yes', manager: 'Yes', marketing: 'Propose', sales: 'No', toConfirm: ['marketing'] },
  { permission: 'Prepare campaigns, send test', superAdmin: 'Yes', manager: 'Yes', marketing: 'Yes', sales: 'No' },
  { permission: 'Approve, launch, cancel campaigns', superAdmin: 'Yes', manager: 'Yes', marketing: 'No', sales: 'No' },
  { permission: 'View reports', superAdmin: 'All', manager: 'All', marketing: 'Customer + campaign', sales: 'To confirm', toConfirm: ['sales'] },
  { permission: 'Export data', superAdmin: 'Yes', manager: 'Yes', marketing: 'No', sales: 'No' },
  { permission: 'Users, roles, settings', superAdmin: 'Yes', manager: 'No', marketing: 'No', sales: 'No' },
  { permission: 'Audit log', superAdmin: 'Yes', manager: 'To confirm', marketing: 'No', sales: 'No', toConfirm: ['manager'] },
];

export const PERMISSIONS_KEY = 'required_permissions';
export const IS_PUBLIC_KEY = 'is_public';

/** Requires every listed permission. */
export const RequirePermissions = (...perms: Permission[]) => SetMetadata(PERMISSIONS_KEY, perms);
/** Skips authentication (sign-in, refresh, webhooks, signed file links). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
