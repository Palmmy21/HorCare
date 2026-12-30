import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost } from '../../utils/api';
import {
  ASSIGNABLE_ROLES, GRANTABLE_LABELS_TH, GRANTABLE_PERMISSIONS, ROLE_LABELS_TH,
  type Permission, type PersonalGrant, type PersonalGrants, type Role,
} from '../../shared/permissions';

interface GrantMember { uid: string; display_name: string; email?: string; role: Role; status?: string; personal_grants: PersonalGrants }
interface GrantsState { roles: Partial<Record<Role, Permission[]>>; members: GrantMember[] }

const label = (p: Permission) => GRANTABLE_LABELS_TH[p] ?? p;

/**
 * The owner's switches for rooms, rent and rates: per role, and per person (a person's own setting wins over the
 * role's). All off at first. Deleting rooms is never a switch: others send a request the owner approves.
 * The server checks and stores everything (api/_members.ts grants_*); this only shows and sends.
 */
export default function TeamGrantsPanel({ ownerUid }: { ownerUid: string }) {
  const [state, setState] = useState<GrantsState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiPost<GrantsState>('members', { action: 'grants_get', owner_uid: ownerUid });
      setState({ roles: r.roles ?? {}, members: (r.members ?? []).filter(m => m.status !== 'disabled') });
    } catch {
      setState({ roles: {}, members: [] });
    }
  }, [ownerUid]);
  useEffect(() => { void load(); }, [load]);

  if (!state) return <div className="card" style={{ padding: '1rem' }}><Loader2 size={18} className="spin" /></div>;

  const roleHas = (role: Role, p: Permission) => (state.roles[role] ?? []).includes(p);

  const setRole = async (role: Role, p: Permission, on: boolean) => {
    const next = GRANTABLE_PERMISSIONS.filter(g => (g === p ? on : roleHas(role, g)));
    setBusy(`${role}:${p}`);
    try {
      await apiPost('members', { action: 'grants_set_role', owner_uid: ownerUid, role, permissions: next });
      toast.success(`${on ? 'เปิด' : 'ปิด'} "${label(p)}" ให้ตำแหน่ง${ROLE_LABELS_TH[role]}แล้ว`);
      await load();
    } catch {
      toast.error('บันทึกไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setBusy(null);
    }
  };

  const setPerson = async (m: GrantMember, p: Permission, v: PersonalGrant | 'role') => {
    const next: Record<string, PersonalGrant | null> = { ...m.personal_grants };
    next[p] = v === 'role' ? null : v;
    setBusy(`${m.uid}:${p}`);
    try {
      await apiPost('members', { action: 'grants_set_member', owner_uid: ownerUid, member_uid: m.uid, personal_grants: next });
      toast.success(`บันทึกสิทธิ์ของ ${m.display_name || m.email} แล้ว`);
      await load();
    } catch {
      toast.error('บันทึกไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setBusy(null);
    }
  };

  // roles in use first, so an owner with two admins sees their row at the top
  const used = new Set(state.members.map(m => m.role));
  const roles = [...ASSIGNABLE_ROLES].sort((a, b) => Number(used.has(b)) - Number(used.has(a)));

  return (
    <div className="card" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      <div>
        <div style={{ fontWeight: 700, display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <KeyRound size={16} /> สิทธิ์ห้อง ค่าเช่า และค่าน้ำไฟ
        </div>
        <p style={{ margin: '0.35rem 0 0', fontSize: '0.8125rem', lineHeight: 1.6, color: 'var(--color-gray-600)' }}>
          ปิดไว้ทุกคนตั้งแต่แรก เปิดได้ทั้งตามตำแหน่ง และรายคน ถ้าตั้งรายคนไว้ จะใช้ค่ารายคนก่อนค่าตามตำแหน่ง
          การลบห้องทำได้เฉพาะเจ้าของหอ คนอื่นกด "ขอลบ" แล้วคุณเป็นคนอนุมัติ ส่วนช่างและแม่บ้านที่เข้าใช้ด้วยเบอร์โทรหรือ LINE ตั้งได้ที่การ์ดของคนนั้นในหน้างานแม่บ้าน
        </p>
      </div>

      <div>
        <div className="form-label" style={{ marginBottom: 6 }}>ตามตำแหน่ง</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {roles.map(role => (
            <div key={role} style={{ border: '1px solid var(--color-gray-200)', borderRadius: 10, padding: '0.5rem 0.75rem' }}>
              <div style={{ fontWeight: 600, fontSize: '0.875rem', marginBottom: 4 }}>
                {ROLE_LABELS_TH[role]}{used.has(role) ? '' : <span style={{ color: 'var(--color-gray-400)', fontWeight: 400 }}> · ยังไม่มีคนในตำแหน่งนี้</span>}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 1rem' }}>
                {GRANTABLE_PERMISSIONS.map(p => (
                  <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', minHeight: 32, cursor: 'pointer' }}>
                    <input
                      type="checkbox" role="switch" checked={roleHas(role, p)} disabled={busy !== null}
                      onChange={e => { void setRole(role, p, e.target.checked); }}
                      style={{ width: 18, height: 18, accentColor: '#15803D' }}
                    />
                    {label(p)}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {state.members.length > 0 && (
        <div>
          <div className="form-label" style={{ marginBottom: 6 }}>รายคน</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {state.members.map(m => (
              <div key={m.uid} style={{ border: '1px solid var(--color-gray-200)', borderRadius: 10, padding: '0.5rem 0.75rem' }}>
                <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{m.display_name || m.email}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--color-gray-500)', marginBottom: 6 }}>{ROLE_LABELS_TH[m.role] ?? m.role}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.4rem 0.75rem' }}>
                  {GRANTABLE_PERMISSIONS.map(p => {
                    const own = m.personal_grants[p];
                    const fromRole = roleHas(m.role, p);
                    return (
                      <label key={p} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.8rem' }}>
                        <span>{label(p)}</span>
                        <select
                          className="form-input" value={own ?? 'role'} disabled={busy !== null}
                          onChange={e => { void setPerson(m, p, e.target.value as PersonalGrant | 'role'); }}
                          style={{ padding: '0.4rem 0.5rem', fontSize: '0.85rem' }}
                        >
                          <option value="role">ตามตำแหน่ง ({fromRole ? 'เปิด' : 'ปิด'})</option>
                          <option value="on">เปิดให้คนนี้</option>
                          <option value="off">ปิดสำหรับคนนี้</option>
                        </select>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
