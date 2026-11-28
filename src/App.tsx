import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { onAuthStateChanged, getRedirectResult } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { auth, db } from './firebase'
import { normalizeRoute, pageView } from './analytics'
import { rememberUser } from './userMemory'
import StorePage from './StorePage.tsx'
import SignIn from './SignIn.tsx'
import SetupStore from './SetupStore.tsx'
import Onboarding from './Onboarding.tsx'
import Dashboard from './Dashboard.tsx'
import BrowsePage from './BrowsePage.tsx'
import BagPage from './BagPage.tsx'
import BulkUpload from './BulkUpload.tsx'
import Inbox from './Inbox.tsx'
import OrderHistory from './OrderHistory.tsx'
import EditStore from './EditStore.tsx'
import PaymentSetup from './PaymentSetup.tsx'
import ProductsPage from './ProductsPage.tsx'
import AnalyticsPage from './AnalyticsPage.tsx'
import Marketing from './Marketing.tsx'
import FeedbackPage from './FeedbackPage.tsx'
import TopNav from './TopNav.tsx'
import Splash from './Splash.tsx'
import LoadingScreen from './LoadingScreen.tsx'
import RecoverPage from './RecoverPage.tsx'
import HelpPage from './HelpPage.tsx'
import ReturnsPage from './ReturnsPage.tsx'
import TermsPage from './TermsPage.tsx'
import NearbyPage from './NearbyPage.tsx'
import BuyerHome from './BuyerHome.tsx'
import BuyerOrders from './BuyerOrders.tsx'
import BuyerOrderDetail from './BuyerOrderDetail.tsx'
import ProfilePage from './ProfilePage.tsx'
import ShoppertainmentPage from './ShoppertainmentPage.tsx'
import ComingSoon from './ComingSoon.tsx'
import BuyerTabs from './BuyerTabs.tsx'
import FeedbackNudge from './FeedbackNudge.tsx'
import DemographicsGate from './DemographicsGate.tsx'
import InterestsAdoption from './InterestsAdoption.tsx'
import ContactPrompt from './ContactPrompt.tsx'
import NewsPage from './NewsPage.tsx'
import NotFound from './NotFound.tsx'
import CookieConsent from './CookieConsent.tsx'
import { getRole, MARKET_HOME } from './role.ts'
import { LIVE, STUDIO, SERVICES } from './sellerNav'
import { SellerLiveProvider } from './sellerLive.tsx'
import { DataSaverProvider } from './dataSaverLive.tsx'
import NetworkGuard from './NetworkGuard.tsx'

function BulkUploadWrapper() {
  const navigate = useNavigate()
  const user = auth.currentUser
  if (!user) return <Navigate to="/" />
  return <BulkUpload sellerId={user.uid} onDone={() => navigate('/dashboard')} />
}

function App() {
  const location = useLocation()
  const [loading, setLoading] = useState(true)
  const [slug, setSlug] = useState<string | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  /** Anonymous buyers are real accounts to Firestore, but not sellers — keep them out of store areas. */
  const [isGuest, setIsGuest] = useState(false)
  const [showSplash, setShowSplash] = useState(true)

  useEffect(() => {
    // If the user was redirected after sign-in (mobile redirect fallback), finalize the redirect login.
    (async () => {
      try {
        await getRedirectResult(auth)
      } catch (err) {
        console.warn('Redirect result error:', err)
      }
    })()

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      try {
        if (user) {
          const guest = !!user.isAnonymous
          setSignedIn(true)
          setIsGuest(guest)
          if (!guest) rememberUser(user) // keep "Continue as" fresh for the next visit
          const docRef = doc(db, 'sellers', user.uid)
          const docSnap = await getDoc(docRef)
          if (docSnap.exists()) {
            setSlug(docSnap.data().slug)
          }
        } else {
          setSignedIn(false)
          setIsGuest(false)
          setSlug(null)
        }
      } catch (err) {
        console.error('Auth state error:', err)
      } finally {
        setLoading(false)
      }
    })
    return () => unsubscribe()
  }, [])

  /**
   * Journey analytics: each route change becomes a `page_viewed` event
   * (`/store/aisha-fabrics` → `/store/:slug`, so routes stay groupable), and the
   * route stamp stays fresh for every event that follows on that page.
   */
  useEffect(() => {
    pageView(normalizeRoute(location.pathname))
  }, [location.pathname])

  if (showSplash) {
    return <Splash onDone={() => setShowSplash(false)} />
  }

  if (loading) return (
    <LoadingScreen message="Getting everything ready for you..." />
  )

  /** Guests (anonymous) can shop and chat, but store areas still need a real account. */
  const sellerOnly = signedIn && !isGuest

  return (
    /* The data saver wraps everything: one setting, read by the feed, the shop pages, the sheets and
       the profile — so turning it off in Settings really does turn it off everywhere. */
    <DataSaverProvider>
      <SellerLiveProvider>
      <NetworkGuard />
      {/* First visit only: the cookie/on-device-storage notice, remembered on this device. */}
      <CookieConsent />
      {/* "What didn't you like?" — asks once, after the app has actually been used. */}
      <FeedbackNudge />
      {/* Age & gender — one time, and it cannot be walked past: it is what recommendations are
          built on. A card rather than an overlay, so it never covers a half-filled order. */}
      <DemographicsGate />
      {/* Optional, so no gate: this only adopts a guest's interests after they sign in. */}
      <InterestsAdoption />
      {/* 📇 Once a phone is proved: the one-time, consent-first "find your friends" ask. It waits
          for a settled screen and for the required age/gender card, and never reads a contact
          until the person opens the picker themselves. */}
      <ContactPrompt />
      {location.pathname !== '/terms' && <TopNav variant={location.pathname === '/bag' ? 'bag' : 'default'} />}
      {/* The buyer's phone navigation — mounted once, for every screen. It hides itself for a seller,
          on the screens that own the whole phone, and (in `responsive.css`) on desktop, where the
          appbar and the page itself are the way around. See `BuyerTabs.tsx`. */}
      <BuyerTabs />
      <Routes>
      {/* Market-first: the PRODUCTS are the front door. A seller with a shop gets their
          dashboard, anyone who tapped "I'm a seller" but has no shop gets the one-time
          question, and everybody else — buyer, guest, or someone "just looking" with no role
          at all — lands in the market. */}
      <Route path="/" element={
        slug ? <Navigate to="/dashboard" /> :
        getRole() === 'seller' ? <Navigate to="/onboarding" /> :
        <Navigate to={MARKET_HOME} />
      } />
      {/* The buyer's home — **Unknown**, the discovery shelf. Open to guests too. */}
      <Route path="/home" element={<BuyerHome />} />
      {/* The buyer's own orders — every shop, one list. The seller's screen stays at /orders.
          A guest is a buyer too: their rgID is the uid the orders were placed under, and the
          phone has always shown them this list. Only a visitor (no session at all) has nothing
          to show, and they are sent to the market as before. */}
      <Route path="/my-orders" element={signedIn ? <BuyerOrders /> : <Navigate to="/" />} />
      {/* 🧾 One order, read-only — the phone's order detail page, at its own address so a refresh,
          a bookmark or a shared link opens that order instead of an empty screen. */}
      <Route
        path="/my-orders/:sellerId/:orderId"
        element={signedIn ? <BuyerOrderDetail /> : <Navigate to="/" />}
      />
      {/* The buyer's own page — who they are to us, what is kept and where it lives. Open to guests
          too (they see what this phone holds), and the one place a buyer can sign out. */}
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/onboarding" element={<Onboarding />} />
      {/* Sign-in has its own route now that "/" is the market. */}
      <Route path="/signin" element={<SignIn />} />
      <Route path="/setup" element={<SetupStore />} />
      <Route path="/store/:slug" element={<StorePage />} />
      <Route path="/dashboard" element={sellerOnly ? <Dashboard /> : <Navigate to="/" />} />
      <Route path="/browse" element={<BrowsePage />} />
      {/* 🛍️▶ Shoppertainment — the market as a channel: one product per screen, edge to edge. Open to
          guests, like Browse: watching is not a member's privilege, and nothing on the channel needs
          an account (the sheet asks for one exactly when Buy or Message does). */}
      <Route path="/shoppertainment" element={<ShoppertainmentPage />} />
      {/* The seller's two video promises. The sidebar, the "More" sheet and the Dashboard's ＋ have
          linked to them since the panel was built, and until now both links landed on "this page
          doesn't exist" — which reads as a bug rather than as a plan. One honest "not yet" each,
          labelled from `sellerNav.ts` so the page and the link can never disagree. */}
      <Route path="/live" element={sellerOnly ? <ComingSoon item={LIVE} /> : <Navigate to="/" />} />
      <Route path="/studio" element={sellerOnly ? <ComingSoon item={STUDIO} /> : <Navigate to="/" />} />
      {/* 🧰 Services & Delivery — the seller's next promise, labelled from the same list as its
          sidebar row and its More sheet entry, so the page and the link cannot disagree. */}
      <Route path="/services-delivery" element={sellerOnly ? <ComingSoon item={SERVICES} /> : <Navigate to="/" />} />
      <Route path="/nearby" element={<NearbyPage />} />
      <Route path="/bag" element={<BagPage />} />
      <Route path="/bulk-upload" element={sellerOnly ? <BulkUploadWrapper /> : <Navigate to="/" />} />
      <Route path="/products" element={sellerOnly ? <ProductsPage /> : <Navigate to="/" />} />
      <Route path="/inbox" element={signedIn ? <Inbox /> : <Navigate to="/" />} />
      <Route path="/my-chats" element={<Navigate to="/inbox" />} />
      <Route path="/orders" element={sellerOnly ? <OrderHistory /> : <Navigate to="/" />} />
      <Route path="/analytics" element={sellerOnly ? <AnalyticsPage /> : <Navigate to="/" />} />
      {/* 📣 Marketing — where a seller turns "my shop exists" into "people open it": the share link,
          the QR for parcels, the per-product table, and the promotion prompts. Seller-only, like
          Analytics: it is full of the shop's own numbers. */}
      <Route path="/marketing" element={sellerOnly ? <Marketing /> : <Navigate to="/" />} />
      <Route path="/edit-store" element={sellerOnly ? <EditStore /> : <Navigate to="/" />} />
      {/* How the seller gets paid. It writes to their own document, so it needs no rules deploy. */}
      <Route path="/payment-setup" element={sellerOnly ? <PaymentSetup /> : <Navigate to="/" />} />
      <Route path="/feedback" element={<FeedbackPage />} />
      {/* 📰 News & Updates — permanent on every account, buyers and sellers alike. It holds the
          account-strength card, the phone reminder and the consent-first friend finder. Open to
          guests: the page explains the account they could make, then offers it. */}
      <Route path="/news" element={<NewsPage />} />
      <Route path="/recover" element={<RecoverPage />} />
      <Route path="/help" element={<HelpPage />} />
      {/* ↩️ Returns & rachett care — the whole policy in plain words, plus this buyer's own running
          returns and tickets. Open to guests on purpose: the promise is not a members' club. */}
      <Route path="/returns" element={<ReturnsPage />} />
      <Route path="/terms" element={<TermsPage />} />
      {/* Any unmatched URL — previously rendered nothing but the top nav. */}
      <Route path="*" element={<NotFound />} />
      </Routes>
    </SellerLiveProvider>
    </DataSaverProvider>
  )
}

export default App