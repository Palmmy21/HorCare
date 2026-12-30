import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react';
import { STARTING_PLAN, baht } from './shared/plans';
import {
  LayoutDashboard, Settings as SettingsIcon,
  Menu, X, LogOut, Clock, Shield, ShieldCheck, Zap, Ban, Package, MessageSquare, Megaphone, BookOpen, KeyRound, Wallet,
  ChevronDown, ChevronLeft, ChevronsUpDown, MessageCircle, Plus, Check, Pencil, Users, Wrench, SlidersHorizontal, Lock, Trash2 as TrashIcon, Archive, Bell, Smartphone, Sparkles, Store, Map as MapIcon, Car, BookOpenText, ReceiptText,
  Gauge, DoorOpen, Building2, BarChart3, Banknote, Crown, Layers, ArrowRight, Globe2, Router as RouterIcon,
  ClipboardCheck,
} from 'lucide-react';
import { OPEN_VIEW_EVENT } from './utils/openView';
import { useAuth } from './hooks/useAuth';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './firebase/config';
import { isHousekeeperUid, signOutHousekeeper, useHousekeeperFeatures } from './hooks/useHousekeepers';
import { useFirestore } from './hooks/useFirestore';
import { useBuildings } from './hooks/useBuildings';
import { useMembership } from './hooks/useMembership';
import { canOpenView, firstOpenView } from './shared/viewAccess';
import { ROLE_LABELS_TH, SEND_BILLS_PERMISSION } from './shared/permissions';
import { STAFF_ROLE_LABELS_TH } from './shared/workOrders';
import { staffPortalUrl } from './shared/staffPortal';
import { useLineThreads } from './hooks/useLineThreads';
import { useSecurityAlerts } from './hooks/useSecurityAlerts';
import { groupNav, groupOfView, isGroupOpen, navGroupDefs, parseSavedState, type NavGroupState, type TransientClose } from './utils/navGroups';
import { useFCMToken } from './hooks/useFCMToken';
import { usePushNotification } from './hooks/usePushNotification';
import { useTheme } from './hooks/useTheme';
import { getCurrentMonth } from './utils/calculations';
import { collectionStyleOf, getWorkspaceTerms } from './utils/workspaceTerminology';
import { HIDDEN_VIEWS } from './shared/erpModules';
import { PLAN_LABELS, planKindOf } from './shared/floorPlan';
import { isAdminUser } from './shared/admin';
import { setAuditContext, logActivity, logActivityAsync } from './utils/auditLog';
import { billsInWing, hasWings, monthStatsOf, roomsInWing, newRoomInWing, validWing, wingLabel, wingsOf } from './shared/wings';
import WingBar from './components/Building/WingBar';
import CategoryBreakdown from './components/Building/CategoryBreakdown';
import { UNIT_CATEGORY_LABELS, categoriesInUse, categoryOf, defaultCategoryFor, unitHasMeters, type UnitCategory } from './shared/unitCategory';
// Core pages — always needed, load eagerly
import Dashboard from './components/Dashboard/Dashboard';
import QuickStart from './components/Dashboard/QuickStart';
const RoomManagement = lazy(() => import('./components/RoomManagement/RoomManagement'));
import MeterRecording from './components/MeterRecording/MeterRecording';
import MeterPlaceBar from './components/MeterRecording/MeterPlaceBar';
const Settings = lazy(() => import('./components/Settings/Settings'));
import LoginPage from './components/Auth/LoginPage';
import GuestHome from './components/Guest/GuestHome';
import { canStartTrial, effectiveLicense, START_TRIAL_KEY, TRIAL_DAYS, trialDaysLeft } from './shared/trial';
import { apiPost } from './utils/api';
import { useMyAccount } from './hooks/useMyAccount';
import { isPaidLicense, getMaxRooms, getMaxBuildings, canSendLine, isPlusOrAbove } from './hooks/useSubscription';
import { useMaintenanceRequests, useStockItems } from './hooks/useMaintenanceRequests';
import { useCleaningRequests } from './hooks/useCleaningRequests';
import SlipNotificationToast, { type ToastKind } from './components/SlipNotificationToast';
import { InboxToasts, NotificationBell } from './components/Notifications/NotificationCenter';
import { useInbox } from './hooks/useInbox';
import { wantsAlert, type AlertType, type InboxItem } from './shared/alerts';
import InstallPrompt, { isPWAStandalone } from './components/PWA/InstallPrompt';
import AddBuildingModal from './components/Building/AddBuildingModal';
import type { HousekeeperSession, DormConfig, InitialBuildingConfig, Room } from './types';
import toast from 'react-hot-toast';
// Heavy pages — lazy loaded so their chunks (jsPDF, html2canvas, Stripe, etc.)
// are downloaded only when the user first navigates to them
const Summary         = lazy(() => import('./components/Summary/Summary'));
const InvoiceTemplatePage = lazy(() => import('./components/Summary/InvoiceTemplatePage'));
const CurrencyPage = lazy(() => import('./components/Payments/CurrencyPage'));
const DocumentArchive = lazy(() => import('./components/DocumentArchive/DocumentArchive'));
const ManualPage      = lazy(() => import('./components/Manual/ManualPage'));
const PaymentsPage    = lazy(() => import('./components/Payments/PaymentsPage'));
const TenantsPage     = lazy(() => import('./components/TenantProfile/TenantsPage'));
const MaidPortalView  = lazy(() => import('./components/Cleaning/MaidPortalView'));
const OperationsPage  = lazy(() => import('./components/Operations/OperationsPage'));
import type { OpsTab } from './shared/viewAccess';
const SecurityPage    = lazy(() => import('./components/Security/SecurityPage'));
const ParcelsPage     = lazy(() => import('./components/Parcels/ParcelsPage'));
const AnnouncementsPage = lazy(() => import('./components/Announcements/AnnouncementsPage'));
const MarketPage = lazy(() => import('./components/Market/MarketPage'));
const AccountingPage = lazy(() => import('./components/Accounting/AccountingPage'));
const LedgerPage = lazy(() => import('./components/Ledger/LedgerPage'));
const FloorPlanPage = lazy(() => import('./components/FloorPlan/FloorPlanPage'));
const ParkingPage = lazy(() => import('./components/Parking/ParkingPage'));
const InternetPage = lazy(() => import('./components/Internet/InternetPage'));
const LeasingPage = lazy(() => import('./components/Leasing/LeasingPage'));
const CollectionsPage = lazy(() => import('./components/Collections/CollectionsPage'));
const MessagesPage    = lazy(() => import('./components/Messages/MessagesPage'));

import UpgradeNudge from './components/Common/UpgradeNudge';
const PricingPage     = lazy(() => import('./components/Pricing/PricingPage'));
const AdminDashboard  = lazy(() => import('./components/Admin/AdminDashboard'));
const FeatureLockedModal = lazy(() => import('./components/FeatureLockedModal'));
const BranchSelector = lazy(() => import('./components/BranchSelector/BranchSelector'));
const ProfileModal = lazy(() => import('./components/Profile/ProfileModal'));
import type { ProfileSection } from './components/Profile/ProfileModal';
import type { BranchTarget } from './components/BranchSelector/BranchSelector';
import { recordBranchAccess } from './hooks/useBranchSummary';
import WorkspaceSwitcher from './components/Workspace/WorkspaceSwitcher';
import { activeBuildingStorageKey } from './shared/workspace';
import { SHELL_BAR_COLOR, assetKindOf } from './shared/assetTheme';

import './index.css';
import './styles/shell.css';
import './styles/assetTheme.css';
import horcareLogo from './assets/horcare_logo.png';
import { AppSkeleton, PageSkeleton } from './components/Common/ShellSkeleton';
import { LOGO_SRC } from './utils/brand';
import { useOwnerSignature } from './hooks/useOwnerSignature';
import { OwnerSignatureContext } from './components/ESignature/OwnerSignatureContext';

function PageLoader({ fullScreen = false }: { fullScreen?: boolean }) {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: fullScreen ? '100dvh' : '60vh',
      height: fullScreen ? '100dvh' : 'auto',
      width: '100%',
      gap: '0.875rem',
      color: 'var(--text-secondary, #557089)',
      fontSize: '0.9375rem',
      fontWeight: 500
    }}>
      <div className="loading-spinner" style={{ width: 36, height: 36, borderWidth: 3 }} />
      <span>กำลังโหลด...</span>
    </div>
  );
}


/** Screens that follow the chosen building (ตึก) of the property. */
const WING_VIEWS: string[] = ['dashboard', 'floorplan', 'parking', 'rooms', 'tenants', 'operations', 'recording', 'summary', 'invoices', 'currency', 'archives', 'payments', 'parcels'];

const VIEW_MODES = ['dashboard', 'floorplan', 'rooms', 'parking', 'internet', 'collections', 'tenants', 'maintenance', 'cleaning', 'operations', 'recording', 'summary', 'invoices', 'currency', 'archives', 'payments', 'parcels', 'workorders', 'messages', 'announcements', 'market', 'accounting', 'ledger', 'leasing', 'security', 'settings', 'manual', 'admin', 'pricing'] as const;
/** 'myjobs' is a menu item, not a screen: it leaves for the staff portal, where a LINE session's repairs and cleaning are together. */
type ViewMode = (typeof VIEW_MODES)[number] | 'myjobs';
const isViewMode = (v: unknown): v is ViewMode => typeof v === 'string' && (VIEW_MODES as readonly string[]).includes(v);
const OPS_TABS: OpsTab[] = ['maintenance', 'cleaning', 'team', 'vendors', 'stock', 'assets', 'expenses', 'fines', 'common_fees'];
/** ใบงาน was removed from ระบบจัดการ: links to it (old alerts, LINE messages, bookmarks) open แจ้งซ่อม instead. */
const opsTabOf = (tab: string | null): OpsTab | null => (tab === 'workorders' ? 'maintenance' : tab && (OPS_TABS as string[]).includes(tab) ? tab as OpsTab : null);

/**
 * A link straight to one screen — /?view=recording, /?view=operations&tab=team — as the team LINE OA sends to admins and
 * housekeepers. Read once at load; the screen still goes through the same sign-in, role and plan checks as the menu.
 */
const DEEP_LINK = (() => {
  const p = new URLSearchParams(window.location.search);
  const view = p.get('view');
  if (view === 'workorders') return { view: 'operations' as ViewMode, tab: 'maintenance' as OpsTab };
  return { view: isViewMode(view) ? view : null, tab: opsTabOf(p.get('tab')) };
})();

function App() {
  const [minSplashDone, setMinSplashDone] = useState(false);
  
  useEffect(() => {
    // a short floor so a fast load still shows the orbiting splash for a moment instead of flashing it
    // 300 ms is enough to avoid a flash; it used to be 1200 ms, which every sign-in had to wait out.
    const timer = setTimeout(() => setMinSplashDone(true), 300);
    return () => clearTimeout(timer);
  }, []);

  const [currentView, setCurrentView] = useState<ViewMode>(DEEP_LINK.view ?? 'dashboard');
  const [opsTab, setOpsTab] = useState<OpsTab>(DEEP_LINK.tab ?? 'maintenance');

  // The phone's (and the browser's) back button moves between screens instead of leaving the app, and the header's
  // back button does the same. Each screen change is one history entry; `navDepth` is how far back there is to go.
  const [navDepth, setNavDepth] = useState(0);
  useEffect(() => {
    const st = window.history.state as { hcView?: string; hcDepth?: number } | null;
    if (st?.hcView === currentView) return;
    if (!st?.hcView) {
      // first screen: also drop ?view=… from the address, so a reload opens the app normally
      window.history.replaceState({ hcView: currentView, hcDepth: 0 }, '', DEEP_LINK.view ? window.location.pathname : undefined);
      return;
    }
    const depth = (st.hcDepth ?? 0) + 1;
    window.history.pushState({ hcView: currentView, hcDepth: depth }, '');
    setNavDepth(depth); // eslint-disable-line react-hooks/set-state-in-effect
  }, [currentView]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { hcView?: string; hcDepth?: number } | null;
      if (!isViewMode(st?.hcView)) return;
      setCurrentView(st.hcView);
      setNavDepth(st.hcDepth ?? 0);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // ตึกย่อยที่เลือกดู ต่อหอ (property id → building_name); empty = every building
  const [wingChoice, setWingChoice] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('horcare_wing_v1') || '{}'); } catch { return {}; }
  });
  // หมวดหมู่ที่เลือกดู ต่อหอ (property id → unit category); empty = every kind
  const [catChoice, setCatChoice] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('horcare_unitcat_v1') || '{}'); } catch { return {}; }
  });
  // a room tapped on the Dashboard's room map: the Tenants page opens its profile on arrival
  const [tenantRoomToOpen, setTenantRoomToOpen] = useState<string | null>(null);
  const clearTenantRoomToOpen = useCallback(() => setTenantRoomToOpen(null), []);
  // the meter page opened for one room (from the billing screen): its number goes in the search box
  const [meterRoomToShow, setMeterRoomToShow] = useState<string | undefined>(undefined);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Sidebar categories: which groups the user left expanded (saved), plus a one-off collapse
  // of the group that holds the page they are on (only valid for that page).
  const [navGroupState, setNavGroupState] = useState<NavGroupState>(() => {
    try { return parseSavedState(localStorage.getItem('horcare_nav_groups_v1')); } catch { return {}; }
  });
  const [transientClose, setTransientClose] = useState<TransientClose | null>(null);
  const [sidebarCollapsedPref, setSidebarCollapsed] = useState(() => {
    return localStorage.getItem('horcare_sidebar_collapsed') === 'true';
  });
  // On a phone the menu is a full-width drawer: the icon-only rail is a desktop/tablet choice.
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia('(max-width: 768px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 768px)');
    const onChange = () => setIsNarrow(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  const sidebarCollapsed = sidebarCollapsedPref && !isNarrow;

  const handleToggleSidebar = () => {
    if (window.innerWidth <= 768) {
      setMobileMenuOpen(false);
    } else {
      setSidebarCollapsed(prev => {
        const next = !prev;
        localStorage.setItem('horcare_sidebar_collapsed', String(next));
        return next;
      });
    }
  };
  const [currentMonth, setCurrentMonth] = useState(getCurrentMonth());
  const [buildingMenuOpen, setBuildingMenuOpen] = useState(false);
  const [isAddBuildingModalOpen, setIsAddBuildingModalOpen] = useState(false);
  const [renamingBuildingId, setRenamingBuildingId] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState('');
  const buildingMenuRef = useRef<HTMLDivElement>(null);
  const [paymentToast, setPaymentToast] = useState<'success' | 'cancel' | null>(null);
  const [pendingPlan, setPendingPlan] = useState<{ planId: string; cycle: string } | null>(null);
  const [showFeatureLockedModal, setShowFeatureLockedModal] = useState<string | null>(null);
  const [deleteBuildingConfirm, setDeleteBuildingConfirm] = useState<string | null>(null);
  const [hasSelectedBranch, setHasSelectedBranch] = useState(false);
  const [continueAsFree, setContinueAsFree] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'billing' | 'contract' | 'integrations' | 'account' | undefined>(undefined);
  const [openSettingsBankModal, setOpenSettingsBankModal] = useState(false);
  const [showAdvancedNav, setShowAdvancedNav] = useState(() => {
    try { return localStorage.getItem('horcare_advanced_nav_v1') === '1'; } catch { return false; }
  });
  const toggleAdvancedNav = () => {
    setShowAdvancedNav(prev => {
      const next = !prev;
      try { localStorage.setItem('horcare_advanced_nav_v1', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };
  // Set by the branch page's badges / account menu; dropped once the user leaves that screen.
  const [paymentsFilter, setPaymentsFilter] = useState<'unpaid' | null>(null);
  // The manual opened from a page starts on that page's section; dropped once the user leaves the manual.
  const [manualSection, setManualSection] = useState<string | null>(null);
  /** โปรไฟล์ของฉัน: open on this section, or closed. */
  const [profileOpen, setProfileOpen] = useState<ProfileSection | null>(null);

  // Theme
  const { themeId, setTheme, mode, setMode } = useTheme();

  // Auth
  const {
    user, profile, loading: authLoading, error: authError,
    emailVerified, login, register, logout: signOutUser, resetPassword,
    sendVerifyEmailViaResend, refreshEmailVerified,
    isPaidExpired, licenseDaysLeft, isBanned, setError
  } = useAuth();

  // An administrator created by an owner works inside that owner's organisation, limited to the buildings and
  // permissions the owner chose. Someone with an account of their own who is on other owners' teams chooses where to
  // work (shared/workspace.ts): their own account, or a team, which then works exactly like an owner-created
  // administrator. Everything below that touches data uses `orgUid`, never the person's own uid.
  const { membership, teams, hasOwn, choose: chooseWorkspace, loading: membershipLoading } = useMembership(user);
  const isStaff = membership !== null;
  const orgUid = membership?.owner_uid ?? user?.uid ?? '';
  // null = the owner, who may do everything
  const staffPermissions = membership ? membership.permissions : null;
  // the plan belongs to the owner: staff inherit it (they cannot read the owner's profile)
  // A running HorCare Pro trial lifts the owner's free plan to Pro (staff get it already applied by the server).
  const planProfile = useMemo(() => {
    if (!profile) return profile;
    if (membership) return { ...profile, license: membership.license as typeof profile.license, access_until: membership.access_until };
    if (isPaidExpired && continueAsFree) return { ...profile, license: 'free' as typeof profile.license, access_until: 0 };
    return { ...profile, license: effectiveLicense(profile) as typeof profile.license };
  }, [profile, membership, isPaidExpired, continueAsFree]);
  const ownTrialDaysLeft = membership ? 0 : trialDaysLeft(profile);
  const hasPaidSubscription = planProfile ? isPaidLicense(planProfile.license) : false;
  const maxBuildings = planProfile ? getMaxBuildings(planProfile.license) : 1;
  const canAddBuilding = maxBuildings > 1 && !isStaff; // only the owner creates buildings
  // Signed out: the guest home (sample property) unless the visitor asked for sign in / sign up / the plans
  const [authScreen, setAuthScreen] = useState<'login' | 'register' | 'pricing' | null>(null);

  // Browser push notification permission state & request helper
  const { permission: notifPermission, requestPermission: requestNotifPermission } = usePushNotification();

  // FCM push notification token — registers silently when permission is already granted, and at once when it is given
  const { status: pushStatus } = useFCMToken(user?.uid ?? null, notifPermission);
  const [dismissedNotifBanner, setDismissedNotifBanner] = useState(() => {
    return sessionStorage.getItem('horcare_dismiss_notif_banner') === 'true';
  });

  // Maid session state (anyone on a property's team, ช่าง or แม่บ้าน: phone + passcode, or from the team LINE OA)
  const [maidSession, setMaidSession] = useState<HousekeeperSession | null>(() => {
    try {
      const raw = localStorage.getItem('horcare_maid_session');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  // this team member's own record, live: what the owner allowed them, their label (ช่าง / แม่บ้าน) and the branch's name
  const { grants: maidGrants, role: maidRole, placeName: maidPlace } = useMyAccount(maidSession);
  // the owner's plan decides AI meter reading for her too (the app cannot read the owner's profile in her session)
  const maidFeatures = useHousekeeperFeatures(maidSession);

  /** A team member asks the owner to delete a room (only the owner deletes; api/_housekeeper-rooms.ts). */
  const requestRoomDelete = async (room: Room) => {
    if (!activeBuildingId) return;
    const reason = window.prompt(`ขอลบ${terms.unitName} ${room.room_number} — เจ้าของหอจะได้รับคำขอและเป็นคนอนุมัติ\nเหตุผล (ถ้ามี):`, '');
    if (reason === null) return;
    try {
      await apiPost('housekeeper-rooms', { action: 'request_delete', owner_uid: orgUid, building_id: activeBuildingId, room_id: room.id, reason: reason.trim() });
      toast.success('ส่งคำขอลบให้เจ้าของหอแล้ว');
    } catch {
      toast.error('ส่งคำขอไม่สำเร็จ กรุณาลองใหม่');
    }
  };

  const handleMaidLogout = () => {
    void signOutHousekeeper();
    setMaidSession(null);
    setCurrentView('dashboard');
  };

  // A housekeeper session is only as good as its Firebase sign-in (a custom token bound to the building). If that is
  // gone — signed out elsewhere, or a session saved by an older version that had no sign-in — end the session.
  useEffect(() => {
    if (!maidSession) return;
    return onAuthStateChanged(auth, u => {
      if (!u || !isHousekeeperUid(u.uid)) {
        localStorage.removeItem('horcare_maid_session');
        setMaidSession(null);
      }
    });
  }, [maidSession]);

  // The owner's e-signature (คลังเอกสาร): printed on every document. Staff read it for the documents they issue;
  // only the owner may change it (Firestore rules). A housekeeper session prints nothing and is not given it.
  const ownerSignature = useOwnerSignature(user && !maidSession ? orgUid : null);

  // Active building — persisted per user in localStorage
  const buildingStorageKey = user ? activeBuildingStorageKey(user.uid, membership) : null;
  const [activeBuildingId, setActiveBuildingId] = useState<string | null>(() => maidSession?.building_id ?? null);

  const effectiveUid = maidSession ? maidSession.owner_uid : (user && !membershipLoading ? orgUid : null);
  const effectiveBuildingId = maidSession ? maidSession.building_id : activeBuildingId;

  // Activity log identity. Maid sessions have no Firebase user, so nothing is logged for them.
  useEffect(() => {
    if (!user || maidSession) {
      setAuditContext(null);
      return;
    }
    setAuditContext({
      organizationId: orgUid,
      userId: user.uid,
      userName: user.displayName || user.email || user.uid,
      role: membership ? membership.role : 'owner',
      propertyId: activeBuildingId,
    });
  }, [user, maidSession, activeBuildingId, orgUid, membership]);

  // One LOGIN event per browser session (page reloads restore the session and are not logins).
  useEffect(() => {
    if (!user || maidSession) return;
    const key = `horcare_login_logged_${user.uid}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch { /* storage blocked — log anyway */ }
    logActivity({ action: 'LOGIN', resourceType: 'session', resourceId: user.uid, resourceLabel: user.email ?? undefined, propertyId: null });
  }, [user, maidSession]);

  const logout = async () => {
    if (user && !maidSession) {
      // Must be written before sign-out (rules need the auth token); don't hang if offline.
      await Promise.race([
        logActivityAsync({ action: 'LOGOUT', resourceType: 'session', resourceId: user.uid, resourceLabel: user.email ?? undefined, propertyId: null }),
        new Promise(resolve => setTimeout(resolve, 1500)),
      ]);
      try { sessionStorage.removeItem(`horcare_login_logged_${user.uid}`); } catch { /* ignore */ }
    }
    await signOutUser();
    setAuthScreen('login');
  };

  // Buildings (multi-building support — Large plan)
  // A housekeeper may read only their own building, never the owner's list of buildings.
  const { buildings: allBuildings, loading: buildingsLoading, addBuilding, renameBuilding, deleteBuilding } = useBuildings(maidSession ? null : effectiveUid, !isStaff);
  // Staff only ever see the buildings they were given; the owner (and a member granted '*') sees them all.
  const buildings = useMemo(
    () => (membership && !membership.property_ids.includes('*') ? allBuildings.filter(b => membership.property_ids.includes(b.id)) : allBuildings),
    [allBuildings, membership],
  );

  // A housekeeper session is locked to its own building and to two screens. These are derived from the
  // session, so they are corrected while rendering (React re-renders at once) instead of in an effect.
  if (maidSession?.building_id && activeBuildingId !== maidSession.building_id) {
    setActiveBuildingId(maidSession.building_id);
  }
  if (maidSession && currentView !== 'cleaning' && currentView !== 'recording') {
    setCurrentView(maidSession.portal ? 'recording' : 'cleaning');
  }

  // Sync activeBuildingId when buildings load
  useEffect(() => {
    if (maidSession?.building_id) return;
    if (buildingsLoading || buildings.length === 0) return;
    const stored = buildingStorageKey ? localStorage.getItem(buildingStorageKey) : null;
    const valid = stored && buildings.some(b => b.id === stored);
    const next = valid ? stored : buildings[0].id;
    setActiveBuildingId(next); // eslint-disable-line react-hooks/set-state-in-effect
  }, [buildingsLoading, buildings, buildingStorageKey, maidSession]);

  // Handle Stripe redirect: ?payment=success|cancel
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('payment');
    if (result === 'success' || result === 'cancel') {
      setPaymentToast(result as 'success' | 'cancel'); // eslint-disable-line react-hooks/set-state-in-effect
      window.history.replaceState({}, '', window.location.pathname);
      setTimeout(() => setPaymentToast(null), result === 'success' ? 6000 : 3000);
    }
  }, []);

  // After login, redirect to pricing and pre-select the plan chosen as guest
  useEffect(() => {
    if (!user) return;
    const pending = localStorage.getItem('horcare_pending_plan');
    if (pending) {
      localStorage.removeItem('horcare_pending_plan');
      try {
        setPendingPlan(JSON.parse(pending)); // eslint-disable-line react-hooks/set-state-in-effect
      } catch { /* ignore malformed pending plan JSON */ }
      setCurrentView('pricing');
    }
  }, [user]);

  // A visitor who chose "try free" on the guest home gets the HorCare Pro trial as soon as their profile exists.
  const trialRequestedRef = useRef(false);
  useEffect(() => {
    if (!user || !profile || membership || trialRequestedRef.current) return;
    let wanted = false;
    try { wanted = localStorage.getItem(START_TRIAL_KEY) === '1'; } catch { /* storage blocked */ }
    if (!wanted) return;
    trialRequestedRef.current = true;
    try { localStorage.removeItem(START_TRIAL_KEY); } catch { /* storage blocked */ }
    if (!canStartTrial(profile)) return;
    apiPost('trial', {})
      .then(() => toast.success(`เริ่มทดลองใช้ HorCare Pro ฟรี ${TRIAL_DAYS} วันแล้ว ใช้ได้ทุกฟีเจอร์`))
      .catch(err => toast.error(`เริ่มทดลองใช้ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)} — กดเริ่มได้อีกครั้งที่หน้าแพ็กเกจ`));
  }, [user, profile, membership]);

  // Close building menu on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (buildingMenuRef.current && !buildingMenuRef.current.contains(e.target as Node)) {
        setBuildingMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Into another workspace: back to its branch page, nothing of the previous one carried over.
  const switchWorkspace = (ownerUid: string | null) => {
    if ((membership?.owner_uid ?? null) === ownerUid) return;
    chooseWorkspace(ownerUid);
    setActiveBuildingId(null);
    setBuildingMenuOpen(false);
    setMobileMenuOpen(false);
    setHasSelectedBranch(false);
    setCurrentView('dashboard');
  };
  const canSwitchWorkspace = teams.length + (hasOwn ? 1 : 0) > 1;

  const handleSwitchBuilding = (id: string) => {
    setActiveBuildingId(id);
    recordBranchAccess(user?.uid, orgUid, id);
    if (buildingStorageKey) localStorage.setItem(buildingStorageKey, id);
    setBuildingMenuOpen(false);
  };

  const handleAddBuildingSubmit = async (name: string, initialConfig: Partial<DormConfig>) => {
    if (isStaff) return; // only the owner creates buildings
    let b: Awaited<ReturnType<typeof addBuilding>>;
    try {
      b = await addBuilding(name, initialConfig);
    } catch (err) {
      // the plan's branch limit (api/_inventory.ts) comes back with a message to show: then the plans page
      toast.error((err as Error).message || 'เพิ่มสาขาไม่สำเร็จ');
      if ((err as { code?: string }).code === 'building_limit') {
        setIsAddBuildingModalOpen(false);
        // from the branch picker the plans page needs a branch to open in
        if (activeBuildingId) setHasSelectedBranch(true);
        setCurrentView('pricing');
      }
      return;
    }
    if (b) {
      handleSwitchBuilding(b.id);
      setHasSelectedBranch(true);
      toast.success(`เพิ่มสาขา "${name}" เรียบร้อยแล้ว 🎉`);
    }
    setBuildingMenuOpen(false);
    setIsAddBuildingModalOpen(false);
  };

  const handleRenameBuilding = async (id: string) => {
    if (isStaff) return;
    if (!renamingName.trim()) return;
    await renameBuilding(id, renamingName);
    setRenamingBuildingId(null);
    setRenamingName('');
  };

  const handleDeleteBuilding = async (id: string) => {
    if (isStaff) return;
    if (buildings.length <= 1) return; // ป้องกันลบตึกสุดท้าย
    await deleteBuilding(id);
    // ถ้าตึกที่ลบคือตึกที่กำลังใช้งาน ให้สลับไปตึกแรกที่เหลือ
    if (activeBuildingId === id) {
      const next = buildings.find(b => b.id !== id);
      if (next) handleSwitchBuilding(next.id);
    }
    setDeleteBuildingConfirm(null);
    setBuildingMenuOpen(false);
  };

  // Firestore — scoped to active building
  const {
    config,
    rooms,
    bills,
    readings,
    fines,
    commonFees,
    loading: dataLoading,
    saveConfig,
    saveRates,
    addRoom,
    addRoomsBulk,
    updateRoom,
    deleteRoom,
    saveBill,
    getBillForRoom,
    getBillsForMonth,
    getPreviousBill,
    closeMonth,
    unlockMonth,
    getMonthStats,
    updateBillPayment,
    updateBillExtras,
    updateBillHeader,
    createRentBills,
    addFine,
    updateFine,
    deleteFine,
    addCommonFee,
    updateCommonFee,
    deleteCommonFee,
  } = useFirestore(effectiveUid, effectiveBuildingId, currentMonth);

  // The neutral shell carries a pastel of the kind of property that is open (shared/assetTheme.ts) on the active item and
  // the branch dot: a dormitory, a market and a hotel still look different at a glance.
  const openBuildingType = buildings.find(b => b.id === effectiveBuildingId)?.building_type ?? config?.building_type;
  const assetKind = (user || maidSession) && effectiveBuildingId ? assetKindOf(openBuildingType) : null;
  useEffect(() => {
    const root = document.documentElement;
    if (assetKind) root.dataset.asset = assetKind; else delete root.dataset.asset;
    // the phone's browser bar follows too
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', root.classList.contains('dark') ? SHELL_BAR_COLOR.dark : SHELL_BAR_COLOR.light);
  }, [assetKind]);


  // Note: Historical bills are intentionally preserved even if a unit is later removed,
  // so past revenue and ledger records never disappear silently.

  // Maintenance badge — real-time count of open/in-progress requests
  // (housekeepers see only cleaning and meter recording; they may not read repairs or stock)
  const { requests: _maintenanceReqs } = useMaintenanceRequests(
    maidSession ? null : effectiveUid,
    effectiveBuildingId,
    undefined,
    { activeOnly: true },
  );
  const pendingMaintenanceCount = _maintenanceReqs.filter(
    r => r.status === 'open' || r.status === 'in_progress'
  ).length;

  // Cleaning requests badge — real-time count of open requests
  const { requests: cleaningRequests } = useCleaningRequests(
    effectiveUid,
    effectiveBuildingId,
    undefined,
    undefined,
    { activeOnly: true },
  );
  const pendingCleaningCount = cleaningRequests.filter(r => r.status === 'pending').length;

  // Payment slip badge — bills waiting for owner confirmation
  const pendingSlipCount = bills.filter(b => b.payment_status === 'pending').length;

  // LINE inbox — live conversations (shared with the Messages page) and the unread badge
  const { threads: lineThreads, unreadTotal: unreadMessages, loading: threadsLoading, error: threadsError } =
    useLineThreads(maidSession ? null : (orgUid || null), maidSession ? null : activeBuildingId);
  // Open security alerts (new LINE bindings etc.) — badge on the Security menu item
  const { openCount: openSecurityAlerts } = useSecurityAlerts(maidSession ? null : (orgUid || null), buildings.map(b => b.id), { openOnly: true });

  // Stock badge — real-time count of items below minimum quantity
  const { items: _stockItems } = useStockItems(maidSession ? null : effectiveUid, effectiveBuildingId);
  const lowStockCount = _stockItems.filter(
    i => i.min_quantity > 0 && i.quantity <= i.min_quantity
  ).length;

  // PWA standalone state
  const [isStandalone, setIsStandalone] = useState(() => isPWAStandalone());
  useEffect(() => {
    const media = window.matchMedia('(display-mode: standalone)');
    const onChange = () => setIsStandalone(isPWAStandalone());
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const stats = getMonthStats(currentMonth);
  const monthBills = getBillsForMonth(currentMonth);

  // One building of the property at a time (ตึก A / ตึก B), when its rooms name more than one
  const wings = hasWings(rooms) ? wingsOf(rooms) : [];
  const activeWing = validWing(activeBuildingId ? wingChoice[activeBuildingId] : null, rooms);
  // …and one kind of property at a time (บ้านเช่า / คอนโด / ที่ดิน), when the branch holds more than one
  const unitCats = categoriesInUse(rooms, config?.building_type);
  const savedCat = activeBuildingId ? catChoice[activeBuildingId] : undefined;
  const activeCat = unitCats.length > 1 && unitCats.includes(savedCat as UnitCategory) ? (savedCat as UnitCategory) : null;
  const scoped = !!(activeWing || activeCat);
  const scopedRooms = useMemo(() => {
    const inWing = roomsInWing(rooms, activeWing);
    return activeCat ? inWing.filter(r => categoryOf(r, config?.building_type) === activeCat) : inWing;
  }, [rooms, activeWing, activeCat, config?.building_type]);
  const scopedBills = useMemo(() => (scoped ? billsInWing(bills, scopedRooms) : bills), [scoped, bills, scopedRooms]);
  // vacant rooms' meter readings: recorded, never billed (shared/meterReading.ts)
  const scopedReadings = useMemo(() => (scoped ? billsInWing(readings, scopedRooms) : readings), [scoped, readings, scopedRooms]);
  // a room added while one building / category is on screen belongs to it, so it shows where it was added
  const newRoomFields = useMemo<Partial<Room>>(() => ({
    ...newRoomInWing(activeWing),
    ...(activeCat && activeCat !== defaultCategoryFor(config?.building_type) ? { unit_category: activeCat } : {}),
  }), [activeWing, activeCat, config?.building_type]);
  const viewLabel = [activeWing ? wingLabel(activeWing) : '', activeCat ? UNIT_CATEGORY_LABELS[activeCat] : ''].filter(Boolean).join(' · ') || null;
  const scopedStats = scoped ? monthStatsOf(scopedRooms, [...scopedBills, ...scopedReadings], currentMonth) : stats;
  const scopedMonthBills = scoped ? scopedBills.filter(b => b.month === currentMonth) : monthBills;
  // units without meters (land…) are billed rent-only, so the meter rounds never list them
  const meterRooms = useMemo(() => scopedRooms.filter(r => unitHasMeters(r, config?.building_type)), [scopedRooms, config?.building_type]);
  const chooseCat = (cat: string | null) => {
    if (!activeBuildingId) return;
    setCatChoice(prev => {
      const next = { ...prev };
      if (cat) next[activeBuildingId] = cat; else delete next[activeBuildingId];
      try { localStorage.setItem('horcare_unitcat_v1', JSON.stringify(next)); } catch { /* storage blocked: choice lasts this session */ }
      return next;
    });
  };
  const chooseWing = (wing: string | null) => {
    if (!activeBuildingId) return;
    setWingChoice(prev => {
      const next = { ...prev };
      if (wing) next[activeBuildingId] = wing; else delete next[activeBuildingId];
      try { localStorage.setItem('horcare_wing_v1', JSON.stringify(next)); } catch { /* storage blocked: choice lasts this session */ }
      return next;
    });
  };
  const terms = getWorkspaceTerms(config?.building_type);
  const collectionStyle = collectionStyleOf(config);

  const navItems = [
    { id: 'dashboard'   as ViewMode, icon: LayoutDashboard, label: 'ภาพรวม' },
    { id: 'floorplan'   as ViewMode, icon: MapIcon,         label: PLAN_LABELS[planKindOf(config?.building_type)].title },
    { id: 'rooms'       as ViewMode, icon: terms.isMarket ? Store : DoorOpen, label: terms.manageUnitsLabel || 'จัดการห้อง' },
    { id: 'parking'     as ViewMode, icon: Car,             label: 'ที่จอดรถ' },
    { id: 'internet'    as ViewMode, icon: RouterIcon,      label: 'อินเทอร์เน็ต' },
    ...(collectionStyle !== 'monthly' ? [{ id: 'collections' as ViewMode, icon: Banknote, label: collectionStyle === 'stall' ? 'เก็บเงินแผง' : 'เก็บค่าห้อง' }] : []),
    ...(terms.usesMeters ? [{ id: 'recording' as ViewMode, icon: Gauge, label: terms.meterRecordingLabel || 'จดมิเตอร์' }] : []),
    { id: 'tenants'     as ViewMode, icon: Users,           label: terms.tenantLabel || 'ผู้เช่า' },
    { id: 'operations'  as ViewMode, icon: Wrench,          label: 'แจ้งซ่อม & บริการ' },
    { id: 'payments'    as ViewMode, icon: Wallet,          label: 'การชำระเงิน' },
    { id: 'ledger'      as ViewMode, icon: BookOpen,        label: 'สมุดบัญชี' },
    { id: 'leasing'     as ViewMode, icon: KeyRound,        label: 'สัญญา & ปล่อยเช่า' },
    { id: 'accounting'  as ViewMode, icon: BarChart3,       label: 'ภาพรวมการเงิน' },
    { id: 'summary'     as ViewMode, icon: ReceiptText,     label: 'ออกบิล & ส่งบิล' },
    { id: 'invoices'    as ViewMode, icon: SlidersHorizontal, label: 'รูปแบบใบแจ้งหนี้' },
    { id: 'currency'    as ViewMode, icon: Globe2,          label: 'สกุลเงินต่างประเทศ' },
    { id: 'archives'    as ViewMode, icon: Archive,         label: 'คลังเอกสาร' },
    { id: 'parcels'     as ViewMode, icon: Package,         label: 'พัสดุ' },
    ...(terms.isMarket ? [{ id: 'market' as ViewMode, icon: Store, label: 'ตลาด & ตรวจยอด' }] : []),
    { id: 'messages'    as ViewMode, icon: MessageSquare,   label: 'แชท LINE' },
    { id: 'announcements' as ViewMode, icon: Megaphone,     label: 'ประกาศ & ตอบอัตโนมัติ' },
    { id: 'security'    as ViewMode, icon: ShieldCheck,     label: 'ความปลอดภัย' },

    { id: 'settings'    as ViewMode, icon: SettingsIcon,    label: 'ตั้งค่า' },
    { id: 'manual'      as ViewMode, icon: BookOpenText,    label: 'คู่มือการใช้งาน' },
    { id: 'pricing'     as ViewMode, icon: Crown,           label: 'แพ็กเกจ' },
  ];

  const isAdmin = isAdminUser(user?.email, profile?.role);

  // Must be added before visibleNavItems is built (filter() copies the array).
  if (isAdmin) {
    navItems.push({ id: 'admin' as ViewMode, icon: Shield, label: 'Admin' });
  }

  const ADVANCED_NAV_IDS: ViewMode[] = [
    'parking', 'leasing', 'invoices', 'currency', 'accounting', 'ledger', 'archives', 'parcels', 'announcements', 'security',
  ];

  const hiddenViews = HIDDEN_VIEWS[collectionStyle];
  const allowedNavItems = maidSession
    ? [
        // from LINE: one page holds every job, repairs and cleaning alike. This app's own screen then only adds rooms, for
        // someone the owner allowed to. Signed in with phone + passcode: this app's screen is the job page.
        ...(maidSession.portal
          ? [{ id: 'myjobs' as ViewMode, icon: ClipboardCheck, label: 'งานของฉัน' },
             ...(maidGrants.some(g => g !== 'rates.update') ? [{ id: 'cleaning' as ViewMode, icon: Building2, label: 'จัดการห้อง' }] : [])]
          : [{ id: 'cleaning' as ViewMode, icon: ClipboardCheck, label: terms.isMarket ? 'ดูแลตลาด/ขยะ' : 'งานของฉัน' }]),
        ...(terms.usesMeters ? [{ id: 'recording' as ViewMode, icon: Gauge, label: terms.meterRecordingLabel || 'จดมิเตอร์' }] : []),
      ]
    : navItems.filter(i => !hiddenViews.includes(i.id) && (!isStaff || canOpenView(i.id, staffPermissions)));

  const visibleNavItems = maidSession || showAdvancedNav
    ? allowedNavItems
    : allowedNavItems.filter(i => !ADVANCED_NAV_IDS.includes(i.id) || i.id === currentView);

  if (paymentsFilter && currentView !== 'payments') setPaymentsFilter(null);
  if (manualSection && currentView !== 'manual') setManualSection(null);
  if (settingsInitialTab && currentView !== 'settings') setSettingsInitialTab(undefined);
  // A staff account is kept on screens it may open (corrected while rendering, like the housekeeper session above).
  if (isStaff && !canOpenView(currentView, staffPermissions)) {
    setCurrentView(firstOpenView(allowedNavItems.map(i => i.id), staffPermissions) as ViewMode);
  }

  // Paid-plan features (any paid plan, or the 30-day HorCare Pro trial). The API refuses the same (api/_plan-gate.ts).
  // Core monthly operations (rooms, tenants, meters, bills, stall collection, bank/PromptPay setup & recording
  // payments) remain open on Free.
  const START_ONLY_VIEWS: ViewMode[] = [
    'maintenance', 'cleaning', 'operations', 'parcels', 'messages', 'announcements',
    'archives', 'accounting', 'ledger', 'leasing', 'security',
    'floorplan', 'parking', 'invoices', 'currency', 'market',
  ];

  const VIEW_LABELS: Record<string, string> = {
    tenants: terms.tenantLabel || 'ผู้เช่า',
    maintenance: 'แจ้งซ่อม',
    cleaning: terms.isMarket ? 'ดูแลตลาด/ขยะ' : 'งานแม่บ้าน',
    operations: 'แจ้งซ่อม & บริการ',
    payments: 'การชำระเงิน',
    parcels: 'พัสดุ',
    messages: 'แชท LINE',
    announcements: 'ประกาศ & ตอบอัตโนมัติ',
    archives: 'คลังเอกสาร',
    accounting: 'ภาพรวมการเงิน',
    ledger: 'สมุดบัญชี',
    leasing: 'สัญญา & ปล่อยเช่า',
    security: 'ความปลอดภัย',
    floorplan: PLAN_LABELS[planKindOf(config?.building_type)].title,
    parking: 'ที่จอดรถ',
    internet: 'อินเทอร์เน็ต',
    invoices: 'รูปแบบใบแจ้งหนี้',
    currency: 'สกุลเงินต่างประเทศ',
    market: 'ตลาด & ตรวจยอด',
  };

  // This account's alerts, live (the bell, the pop-ups). A housekeeper session has none: housekeepers hear on LINE.
  const inbox = useInbox(user && !maidSession ? user.uid : null);

  // a link to another screen from inside a page (src/utils/openView.ts) goes through the same checks as the menu
  const openViewRef = useRef<(v: ViewMode) => void>(() => undefined);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const v = (e as CustomEvent<string>).detail;
      if (isViewMode(v)) openViewRef.current(v);
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpen);
  }, []);

  const handleNavClick = (view: ViewMode) => {
    if (view === 'myjobs') {
      if (maidSession?.portal) window.location.assign(staffPortalUrl(maidSession.portal));
      return;
    }
    setMeterRoomToShow(undefined);
    // แจ้งซ่อม / งานแม่บ้าน are tabs of ระบบจัดการ (a housekeeper session keeps its own cleaning screen); the removed
    // ใบงาน opens แจ้งซ่อม
    if (!maidSession && (view === 'maintenance' || view === 'cleaning' || view === 'workorders')) {
      setOpsTab(view === 'workorders' ? 'maintenance' : view);
      view = 'operations';
    }
    if (!maidSession && START_ONLY_VIEWS.includes(view) && !hasPaidSubscription) {
      setShowFeatureLockedModal(VIEW_LABELS[view] ?? view);
      setMobileMenuOpen(false);
      return;
    }
    setCurrentView(view);
    setMobileMenuOpen(false);
  };
  useEffect(() => { openViewRef.current = handleNavClick; });


  /** An alert was tapped: open the screen it is about (links look like /?view=operations&tab=team). */
  const openAlert = (url: string) => {
    const p = new URLSearchParams(url.split('?')[1] ?? '');
    const view = p.get('view');
    const tab = opsTabOf(p.get('tab'));
    if (!isViewMode(view)) return;
    if (view === 'operations' && tab) setOpsTab(tab);
    handleNavClick(view);
  };
  // The older pop-ups (slips, repairs, housekeeping — drawn from the data on screen) follow the same switches…
  const TOAST_ALERT: Record<ToastKind, AlertType> = {
    slip: 'payment', maintenance_new: 'maintenance', maintenance_status: 'job_status', cleaning_new: 'cleaning', cleaning_status: 'job_status',
  };
  const toastMuted = (kind: ToastKind) => !wantsAlert(inbox.prefs, TOAST_ALERT[kind]);
  // …and already cover status changes of housekeeping jobs on the property on screen, so the inbox pop-up skips those
  // there. New repairs, housekeeping requests and slips always come through the inbox (the server raises them).
  const coveredByDataToasts = (i: InboxItem) => i.building_id === effectiveBuildingId && i.type === 'job_status' && i.kind === 'cleaning';

  // Sidebar: red badge count per view (paid features only), grouped into categories.
  const badgeOf = (id: string): number => {
    if (!hasPaidSubscription) return 0;
    switch (id) {
      case 'cleaning': return pendingCleaningCount;
      case 'operations': return pendingMaintenanceCount + pendingCleaningCount + lowStockCount;
      case 'payments': return pendingSlipCount;
      case 'messages': return unreadMessages;
      case 'security': return openSecurityAlerts;
      default: return 0;
    }
  };

  // Bottom bar (phone): only the everyday screens, in this order, and only those this account may open. At most five.
  const BOTTOM_NAV: [ViewMode, string][] = [
    ['myjobs', 'งานของฉัน'], ['dashboard', 'ภาพรวม'], ['cleaning', maidSession?.portal ? 'จัดการห้อง' : 'งานของฉัน'], ['rooms', terms.isMarket ? 'แผง' : 'ห้อง'],
    ['collections', 'เก็บเงิน'], ['recording', 'จดมิเตอร์'], ['summary', 'บิล'], ['payments', 'ชำระเงิน'], ['messages', 'ข้อความ'],
  ];
  const bottomNavItems = BOTTOM_NAV.flatMap(([id, short]) => {
    const item = allowedNavItems.find(i => i.id === id);
    if (!item) return [];
    if (!maidSession && !hasPaidSubscription && START_ONLY_VIEWS.includes(id)) return [];
    return [{ ...item, short }];
  }).slice(0, 5);

  const navGroups = groupNav(visibleNavItems, navGroupDefs(terms.isMarket));
  const activeNavGroupId = groupOfView(navGroups, currentView);
  const hiddenAdvancedCount = maidSession ? 0 : allowedNavItems.filter(i => ADVANCED_NAV_IDS.includes(i.id) && i.id !== currentView).length;
  const hiddenAdvancedBadge = maidSession ? 0 : allowedNavItems
    .filter(i => ADVANCED_NAV_IDS.includes(i.id) && i.id !== currentView)
    .reduce((n, i) => n + badgeOf(i.id), 0);
  const NAV_GROUP_ICONS: Record<string, React.ElementType> = {
    property: terms.isMarket ? Store : Building2, leasing: Users, billing: ReceiptText, accounting: BarChart3,
    service: Wrench, residents: MessageSquare, system: SettingsIcon, overview: LayoutDashboard,
  };

  const toggleNavGroup = (groupId: string) => {
    if (groupId === activeNavGroupId) {
      // Collapse/expand the group holding the current page; forgotten when the page changes.
      setTransientClose(prev => (prev && prev.groupId === groupId && prev.view === currentView) ? null : { groupId, view: currentView });
      return;
    }
    setNavGroupState(prev => {
      const next: NavGroupState = { ...prev, [groupId]: prev[groupId] === 'open' ? 'closed' : 'open' };
      try { localStorage.setItem('horcare_nav_groups_v1', JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
  };

  const renderNavItem = (item: (typeof navItems)[number], nested = false) => {
    const isLocked = !maidSession && START_ONLY_VIEWS.includes(item.id) && !hasPaidSubscription;
    const badgeCount = badgeOf(item.id);
    const showBadge = badgeCount > 0;
    return (
      <button
        key={item.id}
        className={`nav-item ${nested ? 'nav-subitem' : ''} ${currentView === item.id ? 'active' : ''} ${isLocked ? 'nav-item-locked' : ''}`}
        onClick={() => handleNavClick(item.id)}
        title={item.label}
        aria-label={item.label}
        aria-current={currentView === item.id ? 'page' : undefined}
      >
        <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
          <item.icon size={nested ? 16 : 18} />
          {showBadge && <span className="nav-item-badge sb-dot" aria-hidden />}
        </span>
        <span className="nav-label">{item.label}</span>
        {showBadge && <span className="nav-item-badge sb-count">{badgeCount > 99 ? '99+' : badgeCount}</span>}
        {isLocked && <Lock className="nav-item-lock" size={13} />}
      </button>
    );
  };
  // Sidebar branch button: back to the "choose a branch" welcome page.
  const goToBranchSelector = () => {
    setBuildingMenuOpen(false);
    setMobileMenuOpen(false);
    setHasSelectedBranch(false);
  };

  const handleLogin = async (email: string, password: string) => {
    await login(email, password);
  };

  const handleRegister = async (email: string, password: string, name: string, initialBuilding?: InitialBuildingConfig) => {
    await register(email, password, name, initialBuilding);
  };

  const handleMonthChange = (newMonth: string) => {
    const current = getCurrentMonth();
    const [currentY, currentM] = current.split('-').map(Number);
    const [newY, newM] = newMonth.split('-').map(Number);
    const futureMonths = (newY - currentY) * 12 + (newM - currentM);
    if (futureMonths > 2) {
      toast.error('ยังเลือกดูล่วงหน้าเกิน 2 เดือนไม่ได้');
      return;
    }
    setCurrentMonth(newMonth);
  };

  // Loading state
  if (authLoading || !minSplashDone || (user && membershipLoading)) {
    return (
      // Same markup and styles (index.html) as the splash shown before the script loads, so it continues seamlessly
      <div className="splash-screen">
        <div className="splash-logo-container" role="progressbar" aria-label="กำลังโหลด">
          <img src={LOGO_SRC} alt="HorCare" width={88} height={88} />
        </div>
        <div className="splash-text">กำลังโหลด...</div>
      </div>
    );
  }

  // Banned → block usage and force sign out
  if (user && isBanned) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        minHeight: '100vh', padding: '1.5rem',
        background: 'var(--color-gray-50, #F4F7FB)',
      }}>
        <div style={{
          width: '100%', maxWidth: '420px', background: 'var(--color-white, #FFFFFF)',
          border: '1px solid var(--color-gray-200, #DCE5EF)', borderRadius: '12px',
          padding: '2rem 1.75rem', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem',
        }}>
          <div style={{
            width: 56, height: 56, borderRadius: '12px',
            background: 'var(--color-danger-ultra-light, rgba(198, 40, 40, 0.08))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Ban size={28} color="var(--color-danger, #C62828)" />
          </div>
          <h2 style={{ color: 'var(--color-gray-900, #102A43)', fontWeight: 600, fontSize: '1.375rem', margin: 0 }}>บัญชีถูกระงับการใช้งาน</h2>
          <p style={{ color: 'var(--color-gray-600, #3E5872)', fontSize: '0.875rem', lineHeight: 1.65, margin: 0 }}>
            บัญชีของคุณถูกระงับโดยผู้ดูแลระบบ หากคิดว่าเป็นการผิดพลาด กรุณาติดต่อทีมสนับสนุน
          </p>
          <button type="button" className="btn btn-outline" onClick={logout} style={{ marginTop: '0.5rem', width: '100%', justifyContent: 'center' }}>
            <LogOut size={16} /> ออกจากระบบ
          </button>
        </div>
      </div>
    );
  }

  // Paid plan expired → offer renewal OR safe fallback to Free mode so owners never lose access to their own data.
  if (user && isPaidExpired && !continueAsFree) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        minHeight: '100vh', padding: '1.5rem',
        background: 'var(--color-gray-50, #F4F7FB)',
      }}>
        <div style={{
          width: '100%', maxWidth: '440px', background: 'var(--color-white, #FFFFFF)',
          border: '1px solid var(--color-gray-200, #DCE5EF)', borderRadius: '12px',
          padding: '2rem 1.75rem', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem',
          boxShadow: '0 1px 2px rgba(16, 42, 67, 0.05)',
        }}>
          <div style={{
            width: 56, height: 56, borderRadius: '12px',
            background: 'var(--color-warning-ultra-light, rgba(245, 158, 46, 0.14))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Clock size={28} color="var(--color-warning, #C2410C)" />
          </div>
          <span style={{
            fontSize: '0.75rem', fontWeight: 500, padding: '2px 8px', borderRadius: '6px',
            background: 'var(--color-warning-ultra-light, rgba(245, 158, 46, 0.14))',
            color: 'var(--color-warning, #C2410C)',
          }}>
            ครบรอบการใช้งาน
          </span>
          <h2 style={{ color: 'var(--color-gray-900, #102A43)', fontWeight: 600, fontSize: '1.375rem', margin: 0 }}>
            แพ็กเกจของคุณหมดอายุแล้ว
          </h2>
          <p style={{ color: 'var(--color-gray-600, #3E5872)', fontSize: '0.875rem', lineHeight: 1.65, margin: 0 }}>
            ข้อมูลห้องพักและประวัติบิลทั้งหมดของคุณยังอยู่ครบถ้วน สามารถต่ออายุเพื่อเปิดใช้การส่งบิล LINE และฟีเจอร์อัตโนมัติต่อได้ทันที หรือเข้าดูข้อมูลเดิมในโหมดพื้นฐาน
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', width: '100%', marginTop: '0.25rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              id="upgrade-from-expired"
              onClick={() => {
                const overlay = document.getElementById('expired-pricing-overlay');
                if (overlay) overlay.style.display = 'block';
              }}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              <Crown size={17} /> ต่ออายุแพ็กเกจ <ArrowRight size={16} />
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setContinueAsFree(true)}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              เข้าดูข้อมูลเดิม (โหมดพื้นฐานฟรี)
            </button>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={logout}>
            <LogOut size={15} /> ออกจากระบบ
          </button>
        </div>
        {/* Pricing overlay for expired users */}
        <div
          id="expired-pricing-overlay"
          style={{
            display: 'none', position: 'fixed', inset: 0,
            background: 'var(--color-gray-50, #F4F7FB)', zIndex: 500, overflowY: 'auto',
          }}
        >
          <PricingPage
            profile={profile}
            onBack={() => {
              const overlay = document.getElementById('expired-pricing-overlay');
              if (overlay) overlay.style.display = 'none';
            }}
            onSubscribed={() => {
              window.location.reload();
            }}
          />
        </div>
      </div>
    );
  }

  // Not logged in → show login page
  if (!user && !maidSession) {
    if (authScreen === null) {
      return (
        <GuestHome
          onStartTrial={() => {
            try { localStorage.setItem(START_TRIAL_KEY, '1'); } catch { /* storage blocked: the trial can still be started from Pricing */ }
            setAuthScreen('register');
          }}
          onLogin={() => setAuthScreen('login')}
          onPricing={() => setAuthScreen('pricing')}
        />
      );
    }
    return (
      <LoginPage
        key={authScreen}
        initialMode={authScreen}
        onBack={() => {
          try { localStorage.removeItem(START_TRIAL_KEY); } catch { /* storage blocked */ }
          setAuthScreen(null);
        }}
        onLogin={handleLogin}
        onRegister={handleRegister}
        onResetPassword={resetPassword}
        onMaidLogin={(session) => {
          setMaidSession(session);
          setCurrentView('cleaning');
        }}
        error={authError}
        clearError={() => setError(null)}
      />
    );
  }

  // (Email verification is now optional — users can access immediately after signup)
  // A banner in Settings will prompt them to verify when convenient

  // หน้าเลือกสาขา — before any branch's own data loads, so it shows skeleton cards instead of a spinner.
  // Shown even with one branch (the totals strip), and to anyone with no branch at all (the empty state).
  const noBranches = !buildingsLoading && buildings.length === 0;
  const profileSheet = user && profileOpen && !maidSession ? (
    <Suspense fallback={null}>
      <ProfileModal
        user={user}
        profile={profile}
        membership={membership}
        buildings={buildings}
        initialSection={profileOpen}
        onOpenPricing={!isStaff && activeBuildingId ? () => { setProfileOpen(null); setHasSelectedBranch(true); setCurrentView('pricing'); } : undefined}
        onClose={() => setProfileOpen(null)}
      />
    </Suspense>
  ) : null;
  if (!maidSession && user && (noBranches || ((hasPaidSubscription || canSwitchWorkspace) && !hasSelectedBranch))) {
    const enterBranch = (id: string, target?: BranchTarget) => {
      handleSwitchBuilding(id);
      if (target === 'overdue') { setPaymentsFilter('unpaid'); setCurrentView('payments'); }
      else if (target === 'repairs') { setOpsTab('maintenance'); setCurrentView('operations'); }
      setHasSelectedBranch(true);
    };
    return (
      <Suspense fallback={<PageLoader fullScreen />}>
        <BranchSelector
          buildings={buildings}
          loading={buildingsLoading}
          userUid={user.uid}
          orgUid={orgUid}
          onSelect={enterBranch}
          canAddBuilding={canAddBuilding || (noBranches && !isStaff)}
          onAddBuilding={() => setIsAddBuildingModalOpen(true)}
          onUpgrade={!isStaff && activeBuildingId ? () => { setHasSelectedBranch(true); setCurrentView('pricing'); } : undefined}
          isStaff={isStaff}
          userName={profile?.name || user.displayName || user.email?.split('@')[0] || 'User'}
          userEmail={user.email ?? undefined}
          avatarUrl={user.photoURL}
          roleLabel={membership ? (ROLE_LABELS_TH[membership.role as keyof typeof ROLE_LABELS_TH] ?? 'ทีมงาน') : 'เจ้าของ'}
          onOpenProfile={() => setProfileOpen('profile')}
          onChangePassword={() => setProfileOpen('password')}
          onLogout={() => { void logout(); }}
          workspaceSwitcher={<WorkspaceSwitcher teams={teams} hasOwn={hasOwn} activeOwnerUid={membership?.owner_uid ?? null} onChoose={switchWorkspace} />}
        />
        <AddBuildingModal
          isOpen={isAddBuildingModalOpen}
          onClose={() => setIsAddBuildingModalOpen(false)}
          onAdd={handleAddBuildingSubmit}
        />
        {profileSheet}
      </Suspense>
    );
  }

  // Still loading data (buildings must resolve first so we have a valid buildingId)
  if (!maidSession && (buildingsLoading || dataLoading || !activeBuildingId)) {
    // the app's own shape, shimmering (as the branch picker does), so opening a branch feels immediate
    return <AppSkeleton />;
  }

  if (maidSession && (!activeBuildingId || dataLoading)) {
    return <AppSkeleton />;
  }

  // A screen opened by a link, or left open when the plan or trial ended, gets the same plan check the menu applies
  // (corrected while rendering, like the guards above).
  if (!maidSession && planProfile && !hasPaidSubscription && START_ONLY_VIEWS.includes(currentView)) {
    setCurrentView('dashboard');
  }
  const lineEnabled = planProfile?.license ? canSendLine(planProfile.license) : true;
  const maxRooms = planProfile ? getMaxRooms(planProfile.license) : 5;
  // Free owners see a short "Pro does this for you" card where it would help (components/Common/UpgradeNudge.tsx).
  const showNudges = !maidSession && !isStaff && planProfile?.license === 'free' && !hasPaidSubscription;
  const nudgeTrial = canStartTrial(profile);
  const startProTrial = () => {
    apiPost('trial', {})
      .then(() => toast.success(`เริ่มทดลองใช้ HorCare Pro ฟรี ${TRIAL_DAYS} วันแล้ว ใช้ได้ทุกฟีเจอร์`))
      .catch(() => setCurrentView('pricing'));
  };
  const nudgeProps = { canStartTrial: nudgeTrial, trialDays: TRIAL_DAYS, onStartTrial: startProTrial, onUpgrade: () => setCurrentView('pricing') };
  const unpaidThisMonth = scopedMonthBills.filter(b => b.is_saved && b.payment_status !== 'paid' && b.payment_status !== 'pending').length;
  const savedThisMonth = scopedMonthBills.filter(b => b.is_saved).length;
  const activeBuilding = buildings.find(b => b.id === activeBuildingId);
  // whose meters / jobs are on screen: the branch's own name, for people who work at several
  const placeName = maidSession ? maidPlace : activeBuilding?.name ?? '';
  const headerPlace = maidSession || currentView === 'recording' ? placeName : '';

  return (
    <OwnerSignatureContext.Provider value={ownerSignature.signature}>
    <div className="app-container">
      {profileSheet}
      <SlipNotificationToast
        maintenanceRequests={_maintenanceReqs}
        cleaningRequests={cleaningRequests}
        buildingId={effectiveBuildingId}
        onGoToMaintenance={() => handleNavClick('maintenance')}
        onGoToCleaning={() => handleNavClick(maidSession?.portal ? 'myjobs' : 'cleaning')}
        muted={toastMuted}
      />
      {/* Paid plan near-expiry reminder — nudge to renew before access lapses */}
      {licenseDaysLeft !== null && licenseDaysLeft <= 7 && (
        <div
          className="trial-banner"
          style={{ cursor: 'pointer' }}
          onClick={() => setCurrentView('pricing')}
        >
          <Clock size={16} />
          {licenseDaysLeft === 0
            ? 'แพ็กเกจครบรอบวันนี้ — คลิกเพื่อต่ออายุ'
            : `แพ็กเกจใกล้ครบรอบ เหลือ ${licenseDaysLeft} วัน — คลิกเพื่อต่ออายุ`
          }
          <Zap size={14} style={{ marginLeft: 'auto' }} />
        </div>
      )}
      {/* HorCare Pro trial running — days left, and the way to keep Pro */}
      {licenseDaysLeft === null && ownTrialDaysLeft > 0 && (
        <button type="button" className="trial-banner" style={{ cursor: 'pointer', border: 'none', width: '100%', font: 'inherit' }} onClick={() => setCurrentView('pricing')}>
          <Sparkles size={16} aria-hidden />
          {`กำลังทดลองใช้ HorCare Pro ฟรี เหลือ ${ownTrialDaysLeft} วัน — ดูแพ็กเกจเพื่อใช้ต่อ`}
        </button>
      )}


      {/* Mobile Header */}
      <div className="mobile-header">
        <button
          className="mobile-menu-btn"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          style={{ position: 'relative' }}
        >
          {mobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
          {/* Red dot on hamburger when menu is closed and there are pending items */}
          {!mobileMenuOpen && (pendingMaintenanceCount > 0 || lowStockCount > 0 || pendingSlipCount > 0) && hasPaidSubscription && (
            <span style={{
              position: 'absolute', top: 6, right: 6,
              width: 8, height: 8, borderRadius: '50%',
              background: '#EF4444',
              border: '1.5px solid var(--bg-primary, #fff)',
              boxShadow: '0 0 5px rgba(239,68,68,0.7)',
              pointerEvents: 'none',
            }} />
          )}
        </button>
        <span className="mobile-header-brand"><img src={horcareLogo} alt="" /><b>{headerPlace || 'HorCare'}</b></span>
        <div className="mobile-header-end">
          {user && !maidSession && (
            <NotificationBell inbox={inbox} permissions={staffPermissions} onOpen={openAlert}
              pushPermission={notifPermission} pushStatus={pushStatus} onEnablePush={() => void requestNotifPermission()} />
          )}
          {navDepth > 0 ? (
            <button type="button" className="mobile-back-btn" onClick={() => window.history.back()} aria-label="ย้อนกลับ">
              <ChevronLeft size={20} strokeWidth={2.4} aria-hidden /> กลับ
            </button>
          ) : (!user || maidSession) && (
            <div style={{ width: 44 }}></div>
          )}
        </div>
      </div>

      {/* The same bell on a wide screen, where there is no top bar */}
      <div className="notif-desktop">
        {user && !maidSession && (
          <NotificationBell inbox={inbox} permissions={staffPermissions} onOpen={openAlert}
            pushPermission={notifPermission} pushStatus={pushStatus} onEnablePush={() => void requestNotifPermission()} />
        )}
        <InboxToasts inbox={inbox} onOpen={openAlert} skip={coveredByDataToasts} />
      </div>

      {/* Sidebar */}
      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-logo" style={{ justifyContent: sidebarCollapsed ? 'center' : 'space-between' }}>
          {!sidebarCollapsed ? (
            <>
              <div className="sb-brand">
                <img src={horcareLogo} alt="" />
                <span>HorCare</span>
              </div>
              <button type="button" className="sb-icon-btn" onClick={handleToggleSidebar} aria-label="ย่อแถบเมนู" title="ย่อแถบเมนู">
                <ChevronLeft size={16} />
              </button>
            </>
          ) : (
            <button type="button" className="sb-rail-btn" onClick={handleToggleSidebar} aria-label="ขยายแถบเมนู" title="ขยายแถบเมนู">
              <img src={horcareLogo} alt="HorCare" />
            </button>
          )}
        </div>

        {/* Building Switcher — Plus/Pro (multiple buildings) */}
        {!sidebarCollapsed && canAddBuilding && (
          <div ref={buildingMenuRef} className="sidebar-building-switcher" style={{ position: 'relative' }}>
            <div className="sb-branch">
              <button type="button" className="sb-branch-btn" onClick={goToBranchSelector} title="เลือก/สลับสาขา">
                <span className="sb-branch-dot" aria-hidden />
                <span className="sb-branch-name">{activeBuilding?.name ?? '—'}</span>
                <ChevronsUpDown size={14} />
              </button>
              {/* Manage branches (rename / delete / add). Owner only. */}
              {!isStaff && (
                <button type="button" className="sb-branch-edit" onClick={() => setBuildingMenuOpen(v => !v)} aria-expanded={buildingMenuOpen} title="จัดการสาขา (เปลี่ยนชื่อ / ลบ / เพิ่ม)">
                  <Pencil size={14} />
                </button>
              )}
            </div>

            {buildingMenuOpen && !isStaff && (
              <div className="sb-menu">
                <div className="sb-menu-list">
                  {buildings.map(b => (
                    <div key={b.id} className={`sb-menu-row${b.id === activeBuildingId ? ' is-on' : ''}`}>
                      {renamingBuildingId === b.id ? (
                        <form className="sb-rename" style={{ flex: 1, padding: 4 }} onSubmit={e => { e.preventDefault(); handleRenameBuilding(b.id); }}>
                          <input autoFocus value={renamingName} onChange={e => setRenamingName(e.target.value)} aria-label="ชื่อสาขา" />
                          <button type="submit" title="บันทึก"><Check size={15} /></button>
                          <button type="button" onClick={() => setRenamingBuildingId(null)} title="ยกเลิก"><X size={15} /></button>
                        </form>
                      ) : (
                        <>
                          <button type="button" className="sb-menu-pick" onClick={() => handleSwitchBuilding(b.id)}>
                            {b.id === activeBuildingId ? <Check size={15} /> : <span style={{ width: 15, flexShrink: 0 }} />}
                            <span>{b.name}</span>
                          </button>
                          <button type="button" className="sb-menu-act" onClick={() => { setRenamingBuildingId(b.id); setRenamingName(b.name); }} title="เปลี่ยนชื่อ">
                            <Pencil size={14} />
                          </button>
                          {buildings.length > 1 && (
                            <button type="button" className="sb-menu-act danger" onClick={() => setDeleteBuildingConfirm(b.id)} title="ลบสาขา">
                              <TrashIcon size={14} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
                <div className="sb-menu-foot">
                  {buildings.length >= maxBuildings ? (
                    <span className="sb-menu-note">ครบ {maxBuildings} สาขาแล้วตามแพ็กเกจ</span>
                  ) : (
                    <button type="button" className="sb-menu-add" onClick={() => { setBuildingMenuOpen(false); setIsAddBuildingModalOpen(true); }}>
                      <Plus size={15} /> เพิ่มสาขาใหม่
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Single Building Name Bar — Start plan (1 building, no switcher) */}
        {!sidebarCollapsed && !canAddBuilding && activeBuilding && (
          <div className="sidebar-building-switcher">
            {renamingBuildingId === activeBuilding.id ? (
              <form className="sb-rename" onSubmit={e => { e.preventDefault(); handleRenameBuilding(activeBuilding.id); }}>
                <input autoFocus value={renamingName} onChange={e => setRenamingName(e.target.value)} placeholder="ชื่อหอพัก" aria-label="ชื่อหอพัก" />
                <button type="submit" title="บันทึก"><Check size={15} /></button>
                <button type="button" onClick={() => setRenamingBuildingId(null)} title="ยกเลิก"><X size={15} /></button>
              </form>
            ) : (
              <button
                type="button"
                className="sb-branch-btn"
                style={{ width: '100%' }}
                onClick={() => { if (!isStaff) { setRenamingBuildingId(activeBuilding.id); setRenamingName(activeBuilding.name); } }}
                title={isStaff ? activeBuilding.name : 'คลิกเพื่อเปลี่ยนชื่อ'}
              >
                <span className="sb-branch-dot" aria-hidden />
                <span className="sb-branch-name">{activeBuilding.name}</span>
                {!isStaff && <Pencil size={13} />}
              </button>
            )}
          </div>
        )}


        <nav className="sidebar-nav">
          {maidSession
            ? visibleNavItems.map(item => renderNavItem(item))
            : navGroups.map(group => {
                // A category with a single page is shown as a plain item (e.g. Dashboard).
                if (group.items.length === 1) return renderNavItem(group.items[0]);
                const GroupIcon = NAV_GROUP_ICONS[group.id] ?? SettingsIcon;
                // A collapsed sidebar shows only icons, so every page stays reachable.
                const open = sidebarCollapsed || isGroupOpen(group.id, activeNavGroupId, navGroupState, transientClose, currentView);
                const hasActive = group.id === activeNavGroupId;
                const groupBadge = group.items.reduce((n, i) => n + badgeOf(i.id), 0);
                return (
                  <div key={group.id} className="nav-group">
                    <button
                      type="button"
                      className={`nav-item nav-group-header ${hasActive ? 'has-active' : ''}`}
                      aria-expanded={open}
                      onClick={() => toggleNavGroup(group.id)}
                    >
                      <GroupIcon size={18} />
                      <span className="nav-label">{group.label}</span>
                      {!open && groupBadge > 0 && <span className="nav-item-badge sb-count">{groupBadge > 99 ? '99+' : groupBadge}</span>}
                      <ChevronDown
                        size={16}
                        className="nav-group-chevron"
                        style={{ marginLeft: !open && groupBadge > 0 ? 6 : 'auto', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}
                      />
                    </button>
                    {open && <div className="nav-subitems">{group.items.map(i => renderNavItem(i, true))}</div>}
                  </div>
                );
              })}
          {!maidSession && !sidebarCollapsed && hiddenAdvancedCount > 0 && (
            <button
              type="button"
              className="sb-more-btn"
              onClick={toggleAdvancedNav}
              aria-expanded={showAdvancedNav}
            >
              <Layers size={15} aria-hidden />
              <span>{showAdvancedNav ? 'ย่อเมนูขั้นสูง' : `เครื่องมือขั้นสูง (+${hiddenAdvancedCount})`}</span>
              {!showAdvancedNav && hiddenAdvancedBadge > 0 && (
                <span className="nav-item-badge sb-count">{hiddenAdvancedBadge > 99 ? '99+' : hiddenAdvancedBadge}</span>
              )}
              <ChevronDown
                size={14}
                style={{ marginLeft: !showAdvancedNav && hiddenAdvancedBadge > 0 ? 4 : 'auto', transform: showAdvancedNav ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}
              />
            </button>
          )}
          {!maidSession && !sidebarCollapsed && showAdvancedNav && hiddenAdvancedCount === 0 && (
            <button
              type="button"
              className="sb-more-btn is-open"
              onClick={toggleAdvancedNav}
              aria-expanded={showAdvancedNav}
            >
              <Layers size={15} aria-hidden />
              <span>ย่อเมนูขั้นสูง</span>
              <ChevronDown size={14} style={{ marginLeft: 'auto', transform: 'rotate(180deg)', transition: 'transform 0.2s' }} />
            </button>
          )}
        </nav>

        {/* Upgrade nudge for free users */}
        {planProfile?.license === 'free' && !hasPaidSubscription && !sidebarCollapsed && (
          <button type="button" className="sidebar-upgrade-nudge sb-nudge" onClick={() => handleNavClick('pricing')}>
            <strong><Crown size={14} aria-hidden /> {!isStaff && canStartTrial(profile) ? `ทดลองใช้ Pro ฟรี ${TRIAL_DAYS} วัน` : 'อัปเกรดแพ็กเกจ'}</strong>
            <span>{!isStaff && canStartTrial(profile) ? 'ใช้ได้ทุกฟีเจอร์ ไม่ต้องผูกบัตร' : `เริ่มต้นเพียง ${baht(STARTING_PLAN.monthly)}/เดือน · ส่งบิล LINE`}</span>
          </button>
        )}

        {/* Account, help, sign out */}
        <div className="sidebar-user-info">
          {maidSession ? (
            !sidebarCollapsed && (
              <div className="sb-user" style={{ cursor: 'default' }}>
                <span className="sb-avatar" aria-hidden>{(maidSession.maid_name || '?').slice(0, 1)}</span>
                <span className="sb-user-text"><strong>{maidSession.maid_name}</strong><small>{STAFF_ROLE_LABELS_TH[maidRole]}</small></span>
              </div>
            )
          ) : (
            <button type="button" className="sb-user" onClick={() => { setMobileMenuOpen(false); setProfileOpen('profile'); }} title="โปรไฟล์ · บทบาท · แพ็กเกจ">
              <span className="sb-avatar" aria-hidden>{(profile?.name || profile?.display_name || user?.email || '?').slice(0, 1).toUpperCase()}</span>
              {!sidebarCollapsed && (
                <span className="sb-user-text">
                  <strong>{profile?.name || profile?.display_name || user?.email}</strong>
                  <small>โปรไฟล์ · แพ็กเกจ</small>
                </span>
              )}
            </button>
          )}
          {!sidebarCollapsed && !maidSession && (
            <WorkspaceSwitcher variant="select" teams={teams} hasOwn={hasOwn} activeOwnerUid={membership?.owner_uid ?? null} onChoose={switchWorkspace} />
          )}
          {!isStandalone && (
            <button type="button" className="sb-link" onClick={() => window.dispatchEvent(new CustomEvent('open-pwa-install'))} title="ติดตั้งแอป HorCare">
              <Smartphone aria-hidden />
              {!sidebarCollapsed && <span>ติดตั้งแอป</span>}
            </button>
          )}
          <a className="sb-link" href="https://lin.ee/sBZQ5CF" target="_blank" rel="noopener noreferrer" title="ติดต่อฝ่ายบริการทาง LINE">
            <MessageCircle aria-hidden />
            {!sidebarCollapsed && <span>ติดต่อฝ่ายบริการ</span>}
          </a>
          <button type="button" className="sb-link" onClick={maidSession ? handleMaidLogout : logout} title="ออกจากระบบ">
            <LogOut aria-hidden />
            {!sidebarCollapsed && <span>ออกจากระบบ</span>}
          </button>
          {!sidebarCollapsed && <div className="app-version sb-version">HorCare Property Care</div>}
        </div>
      </aside>

      {/* Overlay for mobile menu */}
      {mobileMenuOpen && (
        <div className="sb-overlay" onClick={() => setMobileMenuOpen(false)} />
      )}

      {/* Phone only: the few screens used every day, one thumb away. Everything else stays in the ☰ menu. */}
      {bottomNavItems.length >= 2 && (
        <nav className="bottom-nav" aria-label="เมนูหลัก">
          {bottomNavItems.map(item => {
            const count = badgeOf(item.id);
            const active = currentView === item.id;
            return (
              <button
                key={item.id} type="button"
                className={`bottom-nav-item ${active ? 'active' : ''}`}
                onClick={() => handleNavClick(item.id)}
                aria-current={active ? 'page' : undefined}
              >
                <span className="bottom-nav-icon">
                  <item.icon size={22} strokeWidth={active ? 2.4 : 2} aria-hidden />
                  {count > 0 && <span className="bottom-nav-badge">{count > 99 ? '99+' : count}</span>}
                </span>
                <span className="bottom-nav-label">{item.short}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Main Content */}
      <main className={`main-content ${sidebarCollapsed ? 'collapsed' : ''}`}>
        {wings.length > 0 && !maidSession && WING_VIEWS.includes(currentView) && (
          <WingBar wings={wings} active={activeWing} onChange={chooseWing} />
        )}
        {unitCats.length > 1 && !maidSession && WING_VIEWS.includes(currentView) && (
          <WingBar
            wings={unitCats} active={activeCat} onChange={chooseCat}
            label="หมวดหมู่" allLabel="ทุกหมวดหมู่" ariaLabel="เลือกหมวดหมู่" icon="category"
            format={c => UNIT_CATEGORY_LABELS[c as UnitCategory] ?? c}
          />
        )}
        {currentView === 'dashboard' && unitCats.length > 1 && !activeCat && !maidSession && (
          <CategoryBreakdown rooms={roomsInWing(rooms, activeWing)} bills={bills} month={currentMonth} buildingType={config?.building_type} onPick={chooseCat} />
        )}
        {/* Browser Notification Permission Banner */}
        {user && notifPermission === 'default' && !dismissedNotifBanner && (
          <div style={{
            background: 'var(--color-white, #FFFFFF)',
            border: '1px solid var(--color-gray-200, #DCE5EF)',
            borderRadius: '12px',
            padding: '0.75rem 1rem',
            marginBottom: '1.25rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.875rem',
            flexWrap: 'wrap',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: 1, minWidth: '220px' }}>
              <div style={{
                width: 36, height: 36, borderRadius: '8px',
                background: 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: 0,
              }}>
                <Bell size={18} color="var(--color-primary, #0A6CC2)" />
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.875rem', color: 'var(--color-gray-900, #102A43)' }}>
                  เปิดรับการแจ้งเตือนจากเบราว์เซอร์
                </div>
                <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500, #557089)', lineHeight: 1.45 }}>
                  เตือนทันทีเมื่อผู้เช่าส่งสลิปใหม่หรือแจ้งซ่อมเข้ามา
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', flexShrink: 0 }}>
              <button
                type="button"
                onClick={async () => {
                  await requestNotifPermission();
                }}
                className="btn btn-primary btn-sm"
              >
                <Bell size={14} /> เปิดแจ้งเตือน
              </button>
              <button
                type="button"
                className="btn-icon"
                onClick={() => {
                  setDismissedNotifBanner(true);
                  sessionStorage.setItem('horcare_dismiss_notif_banner', 'true');
                }}
                aria-label="ปิดการแจ้งเตือนนี้"
                title="ปิดชั่วคราว"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        )}
      <Suspense fallback={<PageSkeleton />}>
        {currentView === 'dashboard' && user && activeBuildingId && !maidSession && staffPermissions === null && (
          <QuickStart
            key={activeBuildingId}
            config={config}
            rooms={rooms}
            bills={bills}
            ownerUid={orgUid}
            buildingId={activeBuildingId}
            onGo={view => handleNavClick(view)}
            onOpenBankSetup={() => {
              setSettingsInitialTab('billing');
              setOpenSettingsBankModal(true);
              setCurrentView('settings');
            }}
          />
        )}
        {currentView === 'dashboard' && showNudges && rooms.length >= Math.floor(maxRooms * 0.8) && (
          <UpgradeNudge id="rooms" title={`ใช้ไปแล้ว ${rooms.length} จาก ${maxRooms} ห้องของแพ็กเกจฟรี`} {...nudgeProps}>
            HorCare Pro ไม่จำกัดจำนวนห้อง และเปิดได้ถึง 5 สาขา
          </UpgradeNudge>
        )}
        {currentView === 'dashboard' && showNudges && unpaidThisMonth > 0 && (
          <UpgradeNudge id="overdue" title={`ยังค้างชำระ ${unpaidThisMonth} ห้องในเดือนนี้`} {...nudgeProps}>
            HorCare Pro ส่งบิลและทวงค่าเช่าทาง LINE ให้อัตโนมัติ ผู้เช่าโอนแล้ว AI ตรวจสลิปให้ทันที
          </UpgradeNudge>
        )}
        {currentView === 'dashboard' && (
          <Dashboard
            config={config}
            stats={scopedStats}
            currentMonth={currentMonth}
            recentBills={scopedMonthBills}
            allBills={scopedBills}
            rooms={scopedRooms}
            onOpenRoom={visibleNavItems.some(i => i.id === 'tenants')
              ? room => { setTenantRoomToOpen(room.id); handleNavClick('tenants'); }
              : undefined}
            permissions={staffPermissions}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            buildingName={activeBuilding?.name}
            onGoToPayments={() => setCurrentView('payments')}
            onGoToPlan={visibleNavItems.some(i => i.id === 'floorplan') ? () => handleNavClick('floorplan') : undefined}
            onGoToAccounting={visibleNavItems.some(i => i.id === 'ledger') ? () => handleNavClick('ledger') : undefined}
            license={planProfile?.license}
            onUpgrade={() => setCurrentView('pricing')}
          />
        )}

        {currentView === 'floorplan' && user && activeBuildingId && !maidSession && (
          <FloorPlanPage
            uid={orgUid}
            buildingId={activeBuildingId}
            config={config}
            rooms={rooms}
            wing={activeWing}
            bills={bills}
            currentMonth={currentMonth}
            maintenance={_maintenanceReqs}
            cleaning={cleaningRequests}
            permissions={staffPermissions}
            actorName={profile?.display_name || user.email || undefined}
            onUpdateRoom={updateRoom}
            onAddRoom={addRoom}
            onDeleteRoom={deleteRoom}
            onOpenTenant={visibleNavItems.some(i => i.id === 'tenants')
              ? room => { setTenantRoomToOpen(room.id); handleNavClick('tenants'); }
              : undefined}
            onNavigate={view => handleNavClick(view)}
          />
        )}

        {currentView === 'parking' && activeBuildingId && !maidSession && (
          <ParkingPage
            uid={orgUid}
            buildingId={activeBuildingId}
            rooms={scopedRooms}
            canEdit={staffPermissions === null || staffPermissions.includes('room.update')}
          />
        )}

        {currentView === 'internet' && user && !maidSession && (
          <InternetPage
            key={activeBuildingId ?? ''}
            ownerUid={orgUid}
            userUid={user.uid}
            buildingId={buildings.some(b => b.id === activeBuildingId) ? activeBuildingId : null}
            buildingName={activeBuilding?.name}
            canEdit={!isStaff}
            noticeAccepted={!!profile?.router_notice_accepted_at}
            onOpenManual={() => { setManualSection('internet'); setCurrentView('manual'); }}
          />
        )}

        {currentView === 'rooms' && (
          <RoomManagement
            rooms={scopedRooms}
            config={config}
            commonFees={commonFees}
            onAddRoom={n => addRoom(n, newRoomFields)}
            onBulkCreate={addRoomsBulk}
            onSaveConfig={saveConfig}
            onUpdateRoom={updateRoom}
            onDeleteRoom={deleteRoom}
            maxRooms={maxRooms - (rooms.length - scopedRooms.length)}
            isTrial={planProfile?.license === 'free'}
            onUpgrade={() => setCurrentView('pricing')}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            isPaid={hasPaidSubscription}
            canManage={staffPermissions === null || staffPermissions.includes('room.edit')}
            canCreate={staffPermissions === null || staffPermissions.includes('room.create')}
            canDelete={staffPermissions === null}
            canEditRates={staffPermissions === null || staffPermissions.includes('rates.update')}
            allRooms={rooms}
            newRoomFields={newRoomFields}
            viewLabel={viewLabel}
            onRequestDelete={staffPermissions === null ? undefined : requestRoomDelete}
          />
        )}

        {currentView === 'tenants' && user && activeBuildingId && (
          <TenantsPage
            rooms={scopedRooms}
            uid={orgUid}
            buildingId={activeBuildingId}
            isPaid={hasPaidSubscription}
            onUpgrade={() => setCurrentView('pricing')}
            onUpdateRoom={updateRoom}
            buildingType={config?.building_type}
            config={config}
            permissions={staffPermissions}
            actorName={profile?.display_name || user.email || undefined}
            openRoomId={tenantRoomToOpen}
            onOpenRoomHandled={clearTenantRoomToOpen}
          />
        )}

        {currentView === 'cleaning' && (
          maidSession ? (
            <MaidPortalView
              session={maidSession}
              buildingName={placeName}
              role={maidRole}
              grants={maidGrants}
              onGoToRecording={() => setCurrentView('recording')}
              onLogout={handleMaidLogout}
            />
          ) : null
        )}

        {currentView === 'operations' && user && activeBuildingId && (
          <OperationsPage
            uid={orgUid}
            buildingId={activeBuildingId}
            rooms={scopedRooms}
            unitName={terms.unitName}
            tab={opsTab}
            onTabChange={setOpsTab}
            permissions={staffPermissions}
            cleaningAvailable={hasPaidSubscription}
            isMarket={terms.isMarket}
            counts={{ maintenance: pendingMaintenanceCount, cleaning: pendingCleaningCount, stock: lowStockCount }}
            fines={fines}
            commonFees={commonFees}
            onAddFine={addFine}
            onUpdateFine={updateFine}
            onDeleteFine={deleteFine}
            onAddCommonFee={addCommonFee}
            onUpdateCommonFee={updateCommonFee}
            onDeleteCommonFee={deleteCommonFee}
          />
        )}

        {currentView === 'recording' && (
          <MeterPlaceBar name={placeName} changeUrl={maidSession?.portal && maidSession.several_places ? staffPortalUrl(maidSession.portal, 'meter') : undefined} />
        )}
        {currentView === 'recording' && (
          <MeterRecording
            key={meterRoomToShow ? `room:${meterRoomToShow}` : 'all'}
            rooms={meterRooms}
            config={config}
            commonFees={commonFees}
            currentMonth={currentMonth}
            onSaveBill={saveBill}
            getBillForRoom={getBillForRoom}
            getPreviousBill={getPreviousBill}
            onMonthChange={handleMonthChange}
            buildingId={activeBuildingId ?? undefined}
            canUseMeterPhoto={maidSession ? maidFeatures.meterPhoto : isPlusOrAbove(planProfile?.license ?? 'free')}
            ownerUid={maidSession ? undefined : orgUid}
            photoOwnerUid={maidSession?.owner_uid}
            // whether a room is empty is asked of the server, which tells a housekeeper that and nothing about the tenant
            propertyOwnerUid={effectiveUid || undefined}
            initialSearch={meterRoomToShow}
            // rates are the owner's; staff or a housekeeper only when the owner allowed it. /api/rates checks and audits it
            onSaveRates={(maidSession ? maidGrants.includes('rates.update') : staffPermissions === null || staffPermissions.includes('rates.update')) ? saveRates : undefined}
            unitName={terms.unitName}
          />
        )}

        {currentView === 'summary' && showNudges && savedThisMonth > 0 && (
          <UpgradeNudge id="send-bills" title={`ออกบิลแล้ว ${savedThisMonth} ห้อง — ส่งให้ผู้เช่าทีละห้องอยู่หรือเปล่า?`} {...nudgeProps}>
            HorCare Pro ส่งบิลเข้า LINE ผู้เช่าทุกห้องในคลิกเดียว พร้อม QR โอนเงินและเตือนก่อนครบกำหนด
          </UpgradeNudge>
        )}
        {currentView === 'summary' && (
          <Summary
            bills={scopedBills}
            readings={scopedReadings}
            rooms={scopedRooms}
            config={config}
            currentMonth={currentMonth}
            stats={scopedStats}
            onRecordRoom={visibleNavItems.some(i => i.id === 'recording') ? room => { handleNavClick('recording'); setMeterRoomToShow(room.room_number); } : undefined}
            canClearBills={staffPermissions === null || staffPermissions.includes('payment.update')}
            onCloseMonth={closeMonth}
            onUnlockMonth={unlockMonth}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            canSendLine={lineEnabled}
            canSendBills={staffPermissions === null || staffPermissions.includes(SEND_BILLS_PERMISSION)}
            onUpgrade={() => setCurrentView('pricing')}
            onEditBillExtras={staffPermissions === null || staffPermissions.includes('payment.update') ? updateBillExtras : undefined}
            onEditBillHeader={staffPermissions === null || staffPermissions.includes('payment.update') ? updateBillHeader : undefined}
            onCreateRentBills={collectionStyle === 'monthly' && (staffPermissions === null || staffPermissions.includes('meter.record')) ? createRentBills : undefined}
            unitName={terms.unitName}
            occupancyAccess={{ leasing: canOpenView('leasing', staffPermissions), tenants: canOpenView('tenants', staffPermissions) }}
            canSetAutoBills={staffPermissions === null && !maidSession && collectionStyle === 'monthly'}
          />
        )}

        {currentView === 'invoices' && (
          <InvoiceTemplatePage
            config={config}
            bills={scopedBills}
            rooms={scopedRooms}
            currentMonth={currentMonth}
            onSaveConfig={saveConfig}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            canEdit={staffPermissions === null || staffPermissions.includes('property.update')}
          />
        )}

        {currentView === 'currency' && (
          <CurrencyPage
            config={config}
            bills={scopedBills}
            onSaveConfig={saveConfig}
            canEdit={staffPermissions === null || staffPermissions.includes('property.update')}
            unitName={terms.unitName}
          />
        )}

        {currentView === 'archives' && (
          <DocumentArchive
            bills={scopedBills}
            rooms={scopedRooms}
            config={config}
            isPaid={hasPaidSubscription}
            onUpgrade={() => setCurrentView('pricing')}
            ownerSignature={staffPermissions === null ? ownerSignature : undefined}
          />
        )}

        {currentView === 'payments' && (
          <PaymentsPage
            bills={scopedBills}
            rooms={scopedRooms}
            config={config}
            currentMonth={currentMonth}
            onMonthChange={handleMonthChange}
            onUpdatePayment={updateBillPayment}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            initialFilter={paymentsFilter ?? undefined}
            key={paymentsFilter ?? 'all'}
          />
        )}



        {currentView === 'leasing' && user && activeBuildingId && !maidSession && (
          <LeasingPage ownerUid={orgUid} buildingId={activeBuildingId} />
        )}
        {currentView === 'collections' && user && activeBuildingId && !maidSession && collectionStyle !== 'monthly' && (
          <CollectionsPage ownerUid={orgUid} buildingId={activeBuildingId} style={collectionStyle} />
        )}

        {currentView === 'ledger' && user && !maidSession && (
          <LedgerPage ownerUid={orgUid} buildings={buildings} />
        )}

        {currentView === 'accounting' && user && !maidSession && (
          <AccountingPage ownerUid={orgUid} buildings={buildings} />
        )}

        {currentView === 'market' && user && activeBuildingId && !maidSession && terms.isMarket && (
          <MarketPage ownerUid={orgUid} buildingId={activeBuildingId} permissions={staffPermissions} dormName={config?.bill_customization?.dorm_name} canSendLine={lineEnabled} />
        )}

        {currentView === 'announcements' && user && activeBuildingId && !maidSession && (
          <AnnouncementsPage ownerUid={orgUid} buildingId={activeBuildingId} />
        )}

        {currentView === 'messages' && user && activeBuildingId && !maidSession && (
          <MessagesPage
            ownerUid={orgUid}
            buildingId={activeBuildingId}
            unitName={terms.unitName}
            threads={lineThreads}
            loading={threadsLoading}
            error={threadsError}
          />
        )}

        {currentView === 'parcels' && user && activeBuildingId && !maidSession && (
          <ParcelsPage
            ownerUid={orgUid}
            buildingId={activeBuildingId}
            rooms={scopedRooms}
            unitName={terms.unitName}
          />
        )}

        {currentView === 'security' && user && !maidSession && (
          <SecurityPage
            ownerUid={orgUid}
            buildings={buildings}
            config={config}
            onSaveConfig={saveConfig}
          />
        )}

        {currentView === 'settings' && (
          <Settings
            config={config}
            onSaveConfig={saveConfig}
            themeId={themeId}
            onSetTheme={setTheme}
            mode={mode}
            onSetMode={setMode}
            emailVerified={emailVerified}
            userEmail={user?.email ?? ''}
            onSendVerifyEmail={sendVerifyEmailViaResend}
            onRefreshEmailVerified={refreshEmailVerified}
            isPaid={hasPaidSubscription}
            onUpgrade={() => setCurrentView('pricing')}
            rooms={rooms}
            uid={orgUid}
            buildingId={activeBuildingId ?? undefined}
            initialTab={settingsInitialTab}
            openBankModal={openSettingsBankModal}
            onBankModalHandled={() => setOpenSettingsBankModal(false)}
            canEditRates={staffPermissions === null || staffPermissions.includes('rates.update')}
          />
        )}

        {currentView === 'manual' && (
          <Suspense fallback={<PageSkeleton />}>
            <ManualPage
              initialSection={manualSection}
              canOpen={v => isViewMode(v) && !hiddenViews.includes(v) && (!isStaff || canOpenView(v, staffPermissions))}
              onOpen={v => { if (isViewMode(v)) setCurrentView(v); }}
            />
          </Suspense>
        )}

        {currentView === 'admin' && isAdmin && (
          <AdminDashboard />
        )}

        {currentView === 'pricing' && (
          <PricingPage
            profile={profile}
            onBack={() => setCurrentView('dashboard')}
            initialPlanId={pendingPlan?.planId}
            initialCycle={pendingPlan?.cycle as 'monthly' | 'yearly' | undefined}
            onSubscribed={() => {
              setPendingPlan(null);
              setCurrentView('dashboard');
            }}
          />
        )}
      </Suspense>
      </main>
      <InstallPrompt />

      {/* Payment result toast */}
      {paymentToast === 'success' && (
        <div style={{
          position: 'fixed', top: '1.25rem', left: '50%', transform: 'translateX(-50%)',
          background: 'linear-gradient(135deg, #15803D, #22A35A)',
          color: '#fff', padding: '0.875rem 1.5rem',
          borderRadius: '14px', boxShadow: '0 4px 24px rgba(34, 163, 90,0.4)',
          zIndex: 1000, display: 'flex', alignItems: 'center', gap: '0.625rem',
          fontWeight: 600, fontSize: '0.9375rem', whiteSpace: 'nowrap',
        }}>
          <Check size={18} />
          ชำระเงินสำเร็จ! แพ็กเกจของคุณเปิดใช้งานแล้ว
          <button
            onClick={() => setPaymentToast(null)}
            style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', marginLeft: '0.25rem', padding: 0, display: 'flex' }}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {paymentToast === 'cancel' && (
        <div style={{
          position: 'fixed', top: '1.25rem', left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(30,37,53,0.96)', border: '1px solid rgba(255,255,255,0.12)',
          color: 'rgba(255,255,255,0.8)', padding: '0.875rem 1.5rem',
          borderRadius: '14px', boxShadow: '0 4px 24px rgba(0,0,0,0.35)',
          zIndex: 1000, display: 'flex', alignItems: 'center', gap: '0.625rem',
          fontWeight: 500, fontSize: '0.9rem', whiteSpace: 'nowrap',
        }}>
          ยกเลิกการชำระเงินแล้ว
          <button
            onClick={() => setPaymentToast(null)}
            style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.4)', cursor: 'pointer', marginLeft: '0.25rem', padding: 0, display: 'flex' }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Feature locked modal (Start+ features) */}
      {showFeatureLockedModal && (
        <FeatureLockedModal
          featureName={showFeatureLockedModal}
          onClose={() => setShowFeatureLockedModal(null)}
          canStartTrial={!isStaff && canStartTrial(profile)}
          onStartTrial={() => {
            setShowFeatureLockedModal(null);
            apiPost('trial', {})
              .then(() => toast.success(`เริ่มทดลองใช้ HorCare Pro ฟรี ${TRIAL_DAYS} วันแล้ว ใช้ได้ทุกฟีเจอร์`))
              .catch(() => setCurrentView('pricing'));
          }}
          onUpgrade={() => {
            setShowFeatureLockedModal(null);
            setCurrentView('pricing');
          }}
        />
      )}

      {/* Delete Building Confirm Modal */}
      {deleteBuildingConfirm && (() => {
        const b = buildings.find(x => x.id === deleteBuildingConfirm);
        if (!b) return null;
        return (
          <div className="modal-overlay" onClick={() => setDeleteBuildingConfirm(null)}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              onClick={e => e.stopPropagation()}
              style={{
                maxWidth: '400px', width: '100%', background: 'var(--color-white, #FFFFFF)',
                border: '1px solid var(--color-gray-200, #DCE5EF)',
                borderRadius: '12px', padding: '1.5rem',
                boxShadow: '0 24px 48px -12px rgba(16, 42, 67, 0.24)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
                <div style={{
                  width: 42, height: 42, borderRadius: '10px',
                  background: 'var(--color-danger-ultra-light, rgba(198, 40, 40, 0.08))',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                }}>
                  <TrashIcon size={20} color="var(--color-danger, #C62828)" />
                </div>
                <h3 style={{ color: 'var(--color-gray-900, #102A43)', fontWeight: 600, fontSize: '1.125rem', margin: 0 }}>
                  ลบสาขา “{b.name}”?
                </h3>
              </div>
              <p style={{ color: 'var(--color-gray-600, #3E5872)', fontSize: '0.875rem', lineHeight: 1.6, margin: '0 0 1.25rem' }}>
                ข้อมูลห้องพักและบิลในสาขานี้จะถูกลบออกจากรายการ และไม่สามารถย้อนกลับได้
              </p>
              <div style={{ display: 'flex', gap: '0.625rem' }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setDeleteBuildingConfirm(null)}
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleDeleteBuilding(deleteBuildingConfirm)}
                  style={{
                    flex: 1.4, justifyContent: 'center',
                    background: 'var(--color-danger, #C62828)', color: '#FFFFFF', border: 'none',
                  }}
                >
                  <TrashIcon size={15} /> ยืนยันลบสาขา
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Add Building / Branch Modal */}
      <AddBuildingModal
        isOpen={isAddBuildingModalOpen}
        onClose={() => setIsAddBuildingModalOpen(false)}
        onAdd={handleAddBuildingSubmit}
      />
    </div>
    </OwnerSignatureContext.Provider>
  );
}

export default App;
