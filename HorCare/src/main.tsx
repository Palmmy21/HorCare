import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import ErrorBoundary from './components/ErrorBoundary.tsx'
import { LOGO_SRC } from './utils/brand'

// Each of these opens from its own link (LINE, QR, a shared page). Loaded on demand, so the owner app does not download
// the tenant portal, the staff pages and POS, and a tenant does not download the owner app's pages.
const TenantPortalPage = lazy(() => import('./components/TenantPortal/TenantPortalPage.tsx'))
const TenantGateway = lazy(() => import('./components/TenantPortal/TenantGateway.tsx'))
const StaffWorkPage = lazy(() => import('./components/WorkOrders/StaffWorkPage.tsx'))
const WalkInPage = lazy(() => import('./components/Market/WalkInPage.tsx'))
const ListingPage = lazy(() => import('./components/Listing/ListingPage.tsx'))
const StaffPortalPage = lazy(() => import('./components/StaffPortal/StaffPortalPage.tsx'))
const StaffGuidePage = lazy(() => import('./components/StaffPortal/StaffGuidePage.tsx'))
const PosCarePage = lazy(() => import('./components/PosCare/PosCarePage.tsx'))
const UnitOwnerSummary = lazy(() => import('./components/Leasing/UnitOwnerSummary.tsx'))

// The same splash as index.html and App.tsx, so the screen does not change while a page's code arrives.
// eslint-disable-next-line react-refresh/only-export-components
function SplashFallback() {
  return (
    <div className="splash-screen">
      <div className="splash-logo-container" role="progressbar" aria-label="กำลังโหลด">
        <img src={LOGO_SRC} alt="HorCare" width={88} height={88} />
      </div>
      <div className="splash-text">กำลังโหลด...</div>
    </div>
  )
}

// ── A new version was deployed while this tab was open → reload once ─────────
// The page still points at the previous build's code-split files, which no longer exist, so opening a page loaded on
// demand (สรุปยอด, รายงาน…) fails with "Failed to fetch dynamically imported module". Vite reports it as
// vite:preloadError; reloading picks up the new build. Once per minute at most, so a real outage cannot loop.
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('horcare_chunk_reload') || 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem('horcare_chunk_reload', String(Date.now()));
  } catch { /* storage blocked: still reload once */ }
  e.preventDefault();
  window.location.reload();
});

// ── Firestore internal assertion error → auto silent reload ──────────────────
// Firebase SDK can enter a broken state when too many listeners are created /
// destroyed quickly (React dev double-mount, tab switching, etc.).
// The only reliable recovery is a page reload; do it silently so users never
// see the error screen for this specific SDK bug.
function isFirestoreInternalError(msg: string) {
  return msg.includes('FIRESTORE') && msg.includes('INTERNAL ASSERTION FAILED');
}

window.addEventListener('error', (e) => {
  if (isFirestoreInternalError(e.message ?? '')) {
    console.warn('[HorCare] Firestore internal error — reloading...', e.message);
    window.location.reload();
  }
});

window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason?.message ?? String(e.reason ?? '');
  if (isFirestoreInternalError(msg)) {
    console.warn('[HorCare] Firestore internal error (promise) — reloading...', msg);
    e.preventDefault();
    window.location.reload();
  }
});

// Route: /portal            → TenantGateway (LIFF auto-identify → redirect to portal)
// Route: ?p=<link>           → TenantPortalPage (the room's portal link, checked by /api/portal)
//        ?uid=&bid=&rid=    → TenantPortalPage, which explains that old links no longer open a portal
// Route: ?w=<link>           → StaffWorkPage (technician / housekeeper job, opened from LINE)
// Route: ?sp=<token>         → StaffPortalPage (all of one technician's / housekeeper's jobs; token from the team LINE OA)
// Route: ?pos=<token>        → PosCarePage (collectors' screen, opened from the HorCare Staff LINE OA; the token signs in once)
// Route: ?guide=staff        → StaffGuidePage (how to register and work in the team LINE OA; public, no data)
// Route: ?walkin=<link>      → WalkInPage (public form for walk-in market vendors; the market's own scan link)
//        ?walkin=1&uid=&bid= → WalkInPage too (links printed before the scan link)
// Route: ?listing=<slug>     → ListingPage (public vacancy page + viewing requests, checked by /api/listing)
// Route: ?unit=<token>       → UnitOwnerSummary (a unit owner's rooms and monthly payouts; read-only, /api/rental-parties)
// Route: everything else    → Owner App
const params = new URLSearchParams(window.location.search);
const isTenantGateway = window.location.pathname === '/portal';
const isTenantPortal = params.has('p') || (params.has('uid') && params.has('bid') && params.has('rid'));
const isStaffWork = params.has('w');
const isStaffPortal = params.has('sp');
const isStaffGuide = params.get('guide') === 'staff';
const isPosCare = params.has('pos');
const isWalkIn = params.has('walkin') && ((params.get('walkin') ?? '').length >= 16 || (params.has('uid') && params.has('bid')));
const isListing = params.has('listing');
const isUnitOwner = params.has('unit');

// eslint-disable-next-line react-refresh/only-export-components
function Root() {
  if (isTenantGateway) return <TenantGateway />;
  if (isStaffWork) return <StaffWorkPage />;
  if (isStaffPortal) return <StaffPortalPage />;
  if (isStaffGuide) return <StaffGuidePage />;
  if (isPosCare) return <PosCarePage />;
  if (isWalkIn) return <WalkInPage />;
  if (isListing) return <ListingPage />;
  if (isUnitOwner) return <UnitOwnerSummary />;
  if (isTenantPortal) return <TenantPortalPage />;
  return <App />;
}

import { Toaster } from 'react-hot-toast';

// NOTE: StrictMode removed — React 18 StrictMode double-mounts effects in dev,
// which causes Firebase listeners to cycle create→destroy→create faster than
// Firestore's Watch stream can handle, triggering INTERNAL ASSERTION errors.
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <Suspense fallback={<SplashFallback />}>
      <Root />
    </Suspense>
    <Toaster position="top-center" toastOptions={{ duration: 4000, style: { background: '#333', color: '#fff', borderRadius: '12px', fontSize: '14px', fontWeight: 500 } }} />
  </ErrorBoundary>,
)
