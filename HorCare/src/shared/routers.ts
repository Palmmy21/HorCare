// อินเทอร์เน็ต: the property's Wi-Fi routers and the button that opens a router's own settings page.
// HorCare only keeps the address. It never talks to the router (no fetch, no iframe), so it cannot know whether the
// person is on the right network: nothing here may claim a router is "connected" or "online".
// firestore.rules (validRouter) checks the same limits; routers.test.ts keeps the two in step.

export type RouterProtocol = 'http' | 'https';

/** users/{uid}/buildings/{bid}/routers/{id}. There is no password field, and the rules refuse unknown fields. */
export interface RouterFields {
  building_id: string;
  name: string;
  ip_address: string;
  protocol: RouterProtocol;
  port?: number;
  location?: string;
  brand_model?: string;
  isp?: string;
  note?: string;
}

/** As stored; created_by / created_at / updated_at are filled in by the system. */
export interface RouterDevice extends RouterFields {
  id: string;
  created_by: string;
}

export const ROUTER_LIMITS = { name: 60, location: 100, brand_model: 100, isp: 60, note: 300 } as const;

const OCTET = '(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])';
/** 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16. The same text is in firestore.rules. */
export const PRIVATE_IP_PATTERN =
  `^(10[.]${OCTET}|172[.](1[6-9]|2[0-9]|3[01])|192[.]168)[.]${OCTET}[.]${OCTET}$`;
const PRIVATE_IP = new RegExp(PRIVATE_IP_PATTERN);
const ANY_IPV4 = new RegExp(`^${OCTET}([.]${OCTET}){3}$`);

export const ROUTER_ERRORS = {
  ip_missing: 'กรุณาใส่ IP ของเราเตอร์ เช่น 192.168.1.1',
  ip_format: 'IP ไม่ถูกต้อง ตัวอย่างที่ถูกคือ 192.168.1.1',
  ip_public: 'ใช้ได้เฉพาะ IP ภายในของเราเตอร์ ดูวิธีหา IP ได้ในคู่มือ',
  building_missing: 'บันทึกไม่ได้ เพราะไม่พบข้อมูลตึก กรุณาเปิดหน้าตึกใหม่อีกครั้ง',
  name_missing: 'กรุณาใส่ชื่อเราเตอร์ เช่น เราเตอร์ชั้น 1',
  port: 'พอร์ตต้องเป็นตัวเลข 1–65535 ถ้าไม่แน่ใจให้เว้นว่าง',
} as const;

export function isPrivateIp(ip: string): boolean {
  return PRIVATE_IP.test(ip);
}

/** The message to show for this IP, or null when it can be saved. */
export function routerIpError(input: string): string | null {
  const ip = input.trim();
  if (!ip) return ROUTER_ERRORS.ip_missing;
  if (!ANY_IPV4.test(ip)) return ROUTER_ERRORS.ip_format;
  return isPrivateIp(ip) ? null : ROUTER_ERRORS.ip_public;
}

export interface RouterForm {
  name: string;
  ip_address: string;
  protocol: RouterProtocol;
  /** As typed; empty = the protocol's own port. */
  port: string;
  location: string;
  brand_model: string;
  isp: string;
  note: string;
}

export const EMPTY_ROUTER_FORM: RouterForm = {
  name: '', ip_address: '', protocol: 'http', port: '', location: '', brand_model: '', isp: '', note: '',
};

export type RouterFormErrors = Partial<Record<'building' | 'name' | 'ip_address' | 'port', string>>;

/** The form as it will be stored (empty optional fields left out), or what is wrong with it. */
export function parseRouterForm(
  f: RouterForm, buildingId: string | null,
): { ok: true; fields: RouterFields } | { ok: false; errors: RouterFormErrors } {
  const errors: RouterFormErrors = {};
  if (!buildingId) errors.building = ROUTER_ERRORS.building_missing;
  const name = f.name.trim().slice(0, ROUTER_LIMITS.name);
  if (!name) errors.name = ROUTER_ERRORS.name_missing;
  const ipError = routerIpError(f.ip_address);
  if (ipError) errors.ip_address = ipError;
  const portText = f.port.trim();
  const port = portText ? Number(portText) : undefined;
  if (port !== undefined && (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535)) errors.port = ROUTER_ERRORS.port;
  if (!buildingId || Object.keys(errors).length > 0) return { ok: false, errors };

  const fields: RouterFields = { building_id: buildingId, name, ip_address: f.ip_address.trim(), protocol: f.protocol };
  if (port !== undefined) fields.port = port;
  for (const k of ['location', 'brand_model', 'isp', 'note'] as const) {
    const v = f[k].trim().slice(0, ROUTER_LIMITS[k]);
    if (v) fields[k] = v;
  }
  return { ok: true, fields };
}

/**
 * The router's address, built only from protocol, IP and port. Null when the stored values are not a private address,
 * so a tampered document can never become a link to somewhere else.
 */
export function routerUrl(r: Pick<RouterFields, 'protocol' | 'ip_address' | 'port'>): string | null {
  if (r.protocol !== 'http' && r.protocol !== 'https') return null;
  if (!isPrivateIp(r.ip_address)) return null;
  if (r.port !== undefined && !(Number.isInteger(r.port) && r.port >= 1 && r.port <= 65535)) return null;
  return `${r.protocol}://${r.ip_address}${r.port === undefined ? '' : `:${r.port}`}/`;
}

export const isLineBrowser = (userAgent: string) => /\bLine\//i.test(userAgent);

/** The link the button opens. LINE's own browser hands a link with openExternalBrowser=1 to the phone's browser. */
export function routerHref(r: Pick<RouterFields, 'protocol' | 'ip_address' | 'port'>, userAgent: string): string | null {
  const url = routerUrl(r);
  return url && isLineBrowser(userAgent) ? `${url}?openExternalBrowser=1` : url;
}

// ── What the person is told (the page and the manual share these) ──────────────────────────────────────────────

export const ROUTER_WIFI_FIRST = 'ต้องต่อ WiFi ของเราเตอร์ตัวนี้ก่อน ใช้เน็ตมือถือหรือ WiFi ที่อื่นจะเปิดไม่ได้';
export const ROUTER_NO_PASSWORD = 'HorCare ไม่เก็บรหัสเราเตอร์ อย่าใส่รหัสในช่องหมายเหตุ';

/** Shown before the first time a person opens a router, and again from the page or the manual. */
export const ROUTER_NOTICES = [
  ROUTER_WIFI_FIRST,
  'การตัดเน็ตและแก้ค่าต่างๆ ทำในหน้าเราเตอร์ HorCare มองไม่เห็นและย้อนค่าที่แก้ให้ไม่ได้',
  'ทำอะไรได้บ้างขึ้นกับรุ่นและสิทธิ์ที่ค่ายเน็ตเปิดให้',
  'เปลี่ยนรหัส WiFi แล้วทุกเครื่องจะหลุด ส่วนการกด Reset อาจล้างค่าของค่ายเน็ตจนใช้เน็ตไม่ได้',
];

export const ROUTER_FIND_IP = [
  'ดูสติกเกอร์ที่ตัวเครื่อง',
  'iPhone: การตั้งค่า > Wi-Fi > กดปุ่ม i ที่ชื่อ WiFi > ดูช่อง "เราเตอร์"',
  'Android: การตั้งค่า > Wi-Fi > รายละเอียดเครือข่าย > ดูช่อง "เกตเวย์" (ชื่อเมนูต่างกันตามยี่ห้อ)',
  'Windows: เปิด Command Prompt พิมพ์ ipconfig > ดูช่อง Default Gateway',
];

export const ROUTER_TROUBLESHOOTING = [
  'เช็กว่าต่อ WiFi ของเราเตอร์ตัวนี้ ไม่ใช่ WiFi สำหรับแขก (Guest)',
  'ปิดเน็ตมือถือและ VPN ชั่วคราว แล้วลองใหม่',
  'ดู IP ในการตั้งค่า WiFi อีกครั้ง ถ้าไม่ตรงให้แก้ใน HorCare',
  'ลองสลับ http กับ https ในหน้าแก้ไขเราเตอร์',
  'ถ้าเบราว์เซอร์เตือนเรื่องใบรับรอง ให้ไปต่อเฉพาะเมื่อแน่ใจว่าต่อ WiFi ของตัวเองและ IP ถูกต้อง',
  'ถ้าเปิดหน้าได้แต่ล็อกอินไม่ผ่าน ให้ติดต่อค่ายเน็ตหรือช่างที่ติดตั้ง ทีม HorCare ไม่มีรหัสนี้',
];
