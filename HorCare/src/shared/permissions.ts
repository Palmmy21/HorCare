// HorCare - RBAC catalog.
// Single source of truth shared by the frontend (UI gating only) and the Vercel
// API (`api/_rbac.ts`, the real enforcement point). Keep this file dependency-free.

export const ROLES = [
  'owner',
  'property_manager',
  'finance',
  'front_desk',
  'technician',
  'housekeeping',
  'market_admin',
  'shop_owner',
  'tenant',
] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'property.update',
  'room.read',
  /** Add rooms. The owner's by default; the owner may give it to a role, a person or a housekeeper. */
  'room.create',
  /**
   * Day-to-day changes on a room that are not its details: the status correction, parking spots, tenant count.
   * Room details and rent need `room.edit`, rates need `rates.update` (see ROOM_INFO_FIELDS / ROOM_RATE_FIELDS).
   */
  'room.update',
  /** Delete rooms: the owner only, never given to anyone. Others ask (api/_housekeeper-rooms.ts request_delete). */
  'room.delete',
  /** Edit a room's details and rent (ROOM_INFO_FIELDS). The owner's by default. */
  'room.edit',
  /** Water and electricity rates, the default rent, and a room's own rates (RATE_CONFIG_FIELDS, ROOM_RATE_FIELDS). The owner's by default. */
  'rates.update',
  'tenant.read', 'tenant.update',
  'invitation.read', 'invitation.create',
  'meter.read', 'meter.record',
  'finance.read',
  'payment.create', 'payment.update', 'payment.reconcile',
  /** Add / edit / disable the bank accounts the property receives money into. */
  'bank_account.manage',
  'contract.read', 'contract.create', 'contract.sign',
  'work_order.read', 'work_order.create', 'work_order.update',
  /** Verify, close or reopen a completed job — kept apart from `update` so the person who did the work can't sign it off. */
  'work_order.verify',
  'parcel.read', 'parcel.create', 'parcel.update',
  'shop.read', 'shop.update',
  'visitor.read', 'visitor.create',
  /** LINE inbox: read tenant conversations / reply as the property. */
  'message.read', 'message.send',
  /** Edit the auto-reply Q&A the LINE bot answers from. */
  'chatbot.manage',
  /** Publish / edit / archive announcements to tenants. */
  'announcement.manage',
  /** Was: set up the Mango export profile (export removed). Kept so stored memberships stay valid; grants nothing now. */
  'accounting.manage',
  /** Open the finance overview (charts across bills, payments, overdue). Named for the removed Mango export. */
  'accounting.export',
  /** HorCare's own books: view the journal and reports. */
  'ledger.read',
  /** Post bills/payments to the books, reverse entries, add manual entries. */
  'ledger.post',
  /** Set up the ledger: chart of accounts, posting accounts, close periods. */
  'ledger.manage',
  /** Leasing: view leads, reservations and leases. */
  'leasing.read',
  /** Leasing: manage leads, reserve rooms, sign / renew / end leases. */
  'leasing.manage',
  /** Collections: see the collector's round, rates, stall plans and day totals. */
  'collections.read',
  /** Collections: take money in the field (cash / transfer), mark a stall absent. */
  'collections.collect',
  /** Collections: set rates and stall plans, void a charge, add extra charges. */
  'collections.manage',
  /** Collections: close the day's cash (counted vs expected). */
  'collections.close',
  /** Bookings (hotel / resort): view the calendar. */
  'booking.read',
  /** Bookings: create, check in / out, cancel. */
  'booking.manage',
  'audit_log.read',
  'member.read', 'member.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: Permission[] = [...PERMISSIONS];

/**
 * Adding, editing and deleting rooms, rent and rates belong to the dorm owner. No role holds them by default; the owner
 * may hand out all but `room.delete` (deleting is always a request the owner approves).
 */
export const OWNER_ONLY_BY_DEFAULT: Permission[] = ['room.create', 'room.edit', 'room.delete', 'rates.update'];
/** Never given to anyone but the owner, by role or by person. */
export const NEVER_GRANTED: Permission[] = ['room.delete', 'member.manage'];

/** What the owner may switch on for a role or one person (Security → สมาชิกและสิทธิ์). Deleting rooms is never one. */
export const GRANTABLE_PERMISSIONS: Permission[] = OWNER_ONLY_BY_DEFAULT.filter(p => !NEVER_GRANTED.includes(p));

export const GRANTABLE_LABELS_TH: Partial<Record<Permission, string>> = {
  'room.create': 'เพิ่มห้อง',
  'room.edit': 'แก้ไขห้องและค่าเช่า',
  'rates.update': 'ตั้งค่าน้ำค่าไฟ',
};

/** One person's own setting for a grantable permission: 'on' / 'off' win over their role's setting. */
export type PersonalGrant = 'on' | 'off';
export type PersonalGrants = Partial<Record<Permission, PersonalGrant>>;

/** The owner's settings per role (users/{owner}/data/team_grants): the grantable permissions switched on for each role. */
export interface TeamGrants { roles: Partial<Record<Role, Permission[]>> }

export function cleanTeamGrants(raw: unknown): TeamGrants {
  const roles: Partial<Record<Role, Permission[]>> = {};
  const r = raw && typeof raw === 'object' ? (raw as { roles?: unknown }).roles : undefined;
  if (r && typeof r === 'object') {
    for (const [role, list] of Object.entries(r as Record<string, unknown>)) {
      if (!isRole(role) || role === 'owner' || !Array.isArray(list)) continue;
      roles[role] = GRANTABLE_PERMISSIONS.filter(p => list.includes(p));
    }
  }
  return { roles };
}

export function cleanPersonalGrants(raw: unknown): PersonalGrants {
  const out: PersonalGrants = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const p of GRANTABLE_PERMISSIONS) {
    const v = (raw as Record<string, unknown>)[p];
    if (v === 'on' || v === 'off') out[p] = v;
  }
  return out;
}

/**
 * What a member may do: the role's permissions, plus the grantable ones the owner switched on for the role, where a
 * person's own setting wins over the role's ('on' gives it even if the role's is off, 'off' takes it away even if the
 * role's is on). Never more than the grantable list on top of the role; never room.delete or member.manage.
 */
export function effectivePermissions(role: Role, roleGrants?: readonly Permission[] | null, personal?: PersonalGrants | null): Permission[] {
  const out = [...permissionsForRole(role)];
  if (role === 'owner') return out;
  for (const p of GRANTABLE_PERMISSIONS) {
    const own = personal?.[p];
    if ((own === 'on' || (own !== 'off' && (roleGrants ?? []).includes(p))) && !out.includes(p)) out.push(p);
  }
  return out;
}

/** A room's details and rent: changing any of these needs `room.edit` (firestore.rules roomInfoKeys keeps the same list). */
export const ROOM_INFO_FIELDS = [
  'room_number', 'room_type', 'rent_amount', 'rent_type', 'deposit_amount', 'common_fee_overrides', 'is_active',
  'floor', 'building_name', 'zone', 'stall_size', 'area_sqm', 'business_type', 'unit_category', 'has_meters',
  'amenities', 'language', 'due_day', 'bill_footer',
] as const;
/** A room's own rates: changing any of these needs `rates.update` (firestore.rules roomRateKeys). */
export const ROOM_RATE_FIELDS = ['custom_electricity_rate', 'custom_water_config', 'elec_mode', 'water_mode'] as const;
/** The property's rates and default rent in data/config: changing any needs `rates.update` (firestore.rules rateConfigKeys). */
export const RATE_CONFIG_FIELDS = ['electricity_rate', 'electricity_config', 'water_config', 'commercial_water_config', 'room_rent'] as const;

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ALL,
  // Everything except managing who else has access, and what is the owner's by default (rooms, rent, rates).
  property_manager: ALL.filter(p => p !== 'member.manage' && !OWNER_ONLY_BY_DEFAULT.includes(p)),
  finance: [
    'room.read', 'tenant.read', 'finance.read', 'meter.read',
    'payment.create', 'payment.update', 'payment.reconcile', 'contract.read', 'accounting.export', 'ledger.read', 'ledger.post', 'leasing.read',
    'collections.read', 'collections.close', 'booking.read',
  ],
  front_desk: [
    'room.read', 'tenant.read', 'invitation.read', 'invitation.create', 'meter.read',
    'payment.create', 'parcel.read', 'parcel.create', 'parcel.update',
    'work_order.read', 'work_order.create', 'visitor.read', 'visitor.create',
    'message.read', 'message.send', 'announcement.manage', 'leasing.read', 'leasing.manage',
    'collections.read', 'collections.collect', 'booking.read', 'booking.manage',
  ],
  // One team (src/shared/workOrders.ts STAFF_ROLES): both labels do jobs and record meters, and nothing else.
  technician: ['room.read', 'meter.read', 'meter.record', 'work_order.read', 'work_order.update'],
  housekeeping: ['room.read', 'meter.read', 'meter.record', 'work_order.read', 'work_order.update'],
  market_admin: [
    'room.read', 'room.update', 'tenant.read', 'shop.read', 'shop.update',
    'visitor.read', 'visitor.create', 'collections.read', 'collections.collect',
  ],
  shop_owner: ['shop.read'],
  tenant: [],
};

/** Roles an owner may assign to a member (never 'owner'; tenants don't use this system). */
export const ASSIGNABLE_ROLES: Role[] = ROLES.filter(r => r !== 'owner' && r !== 'tenant');

export const ROLE_LABELS_TH: Record<Role, string> = {
  owner: 'เจ้าของ',
  property_manager: 'ผู้จัดการอาคาร',
  finance: 'การเงิน',
  front_desk: 'เคาน์เตอร์/ต้อนรับ',
  technician: 'ช่าง',
  housekeeping: 'แม่บ้าน',
  market_admin: 'ผู้ดูแลตลาด',
  shop_owner: 'เจ้าของร้านค้า',
  tenant: 'ผู้เช่า',
};

/**
 * Sending bills to tenants on LINE (the whole month, or one room) and chasing unpaid ones: the owner, the property manager and finance —
 * the roles that may change a payment. Checked by the API (api/_send-line-bills.ts, api/remind-manual.ts); the UI only hides the buttons.
 */
export const SEND_BILLS_PERMISSION: Permission = 'payment.update';

export function permissionsForRole(role: Role): Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && permissionsForRole(role).includes(permission);
}

/** Member document stored at users/{ownerUid}/members/{memberUid}. */
export interface MemberDoc {
  uid: string;
  email: string;
  display_name: string;
  role: Role;
  /** Denormalised from the role at write time so Firestore rules can check it. */
  permissions: Permission[];
  /** Building ids this member may access, or ['*'] for every property. */
  property_ids: string[];
  status: 'active' | 'disabled';
  created_at: string;
  created_by: string;
  /** True when the owner created the sign-in account for this person (email + password) — see api/_member-accounts.ts. */
  managed?: boolean;
  /** The owner's own settings for this person (GRANTABLE_PERMISSIONS); they win over the role's. */
  personal_grants?: PersonalGrants;
  /** Phone number a managed account may also sign in with (set by the owner at creation). */
  phone?: string;
}
