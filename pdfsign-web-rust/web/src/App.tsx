import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { lazy, Suspense, useEffect, useState } from "react";
import { api, User } from "./api";
import { ToastProvider } from "./toast";
import AppShell from "./components/AppShell";
import MarketingShell from "./components/MarketingShell";
import LandingPage from "./pages/LandingPage";
import LoginPage from "./pages/LoginPage";
import RegisterPage from "./pages/RegisterPage";
import { ForgotPasswordPage, ResetPasswordPage } from "./pages/PasswordPages";
import VerifyPage from "./pages/VerifyPage";
import FaqPage from "./pages/public/FaqPage";
import BlogIndexPage from "./pages/public/BlogIndexPage";
import BlogPostPage from "./pages/public/BlogPostPage";
import SignerPage from "./pages/public/SignerPage";
import OfflinePage from "./pages/public/OfflinePage";
import DocsServicePage from "./pages/public/DocsServicePage";
import { PrivacyPage, TermsPage } from "./pages/public/LegalPages";
import SignPdfPage from "./pages/public/SignPdfPage";
import NotFoundPage from "./pages/public/NotFoundPage";
import { APP_META, metaFor, NOT_FOUND_META } from "./seo/site";

// App pages load on demand: keeps the public pages light and SSR-safe (pdf.js).
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const DocumentsPage = lazy(() => import("./pages/DocumentsPage"));
const PlaceBoxPage = lazy(() => import("./pages/PlaceBoxPage"));
const JobPage = lazy(() => import("./pages/JobPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const TemplatesPage = lazy(() => import("./pages/TemplatesPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const EnvelopesPage = lazy(() => import("./pages/EnvelopesPage"));
const EnvelopeNewPage = lazy(() => import("./pages/EnvelopeNewPage"));
const AuditPage = lazy(() => import("./pages/AuditPage"));
const SignRequestPage = lazy(() => import("./pages/public/SignRequestPage"));
const VerifyEmailPage = lazy(() => import("./pages/VerifyEmailPage"));
const VerifyDocPage = lazy(() => import("./pages/public/VerifyDocPage"));

const pageFallback = (
  <div style={{ padding: 32 }}>
    <div className="skeleton" style={{ height: 120, maxWidth: 720 }} />
  </div>
);

/** Keep <title>/description in step with client-side navigation. */
function useDocumentMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const isApp = /^\/(dashboard|documents|d\/|jobs\/|templates|settings|admin|yeu-cau-ky|van-ban-ky|ky\/|xm\/)/.test(pathname);
    const m = metaFor(pathname) || (isApp ? APP_META : NOT_FOUND_META);
    document.title = m.title;
    document.querySelector('meta[name="description"]')?.setAttribute("content", m.description);
  }, [pathname]);
}

/** After sign-in, go to `?next=` when it is a same-site path, else the dashboard. */
function GoNext() {
  const [sp] = useSearchParams();
  const n = sp.get("next");
  const to = n && n.startsWith("/") && !n.startsWith("//") ? n : "/dashboard";
  return <Navigate to={to} replace />;
}

/** Public page wrapper: marketing header/footer. */
function Pub({ user, children }: { user: User | null; children: React.ReactNode }) {
  return <MarketingShell user={user}>{children}</MarketingShell>;
}

function Guard({
  user,
  onLogout,
  children,
}: {
  user: User;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  return (
    <AppShell user={user} onLogout={onLogout}>
      <Suspense fallback={pageFallback}>{children}</Suspense>
    </AppShell>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const nav = useNavigate();
  useDocumentMeta();

  useEffect(() => {
    api<User>("/auth/me")
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    setUser(null);
    nav("/");
  }

  // Public pages render at once (and are prerendered for crawlers); only app
  // routes wait for the session check.
  const authGate = (el: React.ReactNode) => (loading ? pageFallback : el);

  return (
    <ToastProvider>
      <Routes>
        <Route
          path="/"
          element={
            <MarketingShell user={user}>
              <LandingPage user={user} onAuth={setUser} />
            </MarketingShell>
          }
        />
        <Route
          path="/login"
          element={user ? <GoNext /> : <LoginPage onAuth={setUser} />}
        />
        <Route
          path="/register"
          element={user ? <GoNext /> : <RegisterPage onAuth={setUser} />}
        />
        <Route
          path="/verify"
          element={
            user ? (
              <Guard user={user} onLogout={logout}>
                <VerifyPage />
              </Guard>
            ) : (
              <MarketingShell user={null}>
                <div className="section" style={{ paddingTop: 32 }}>
                  <VerifyPage />
                </div>
              </MarketingShell>
            )
          }
        />
        <Route
          path="/dashboard"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <DashboardPage user={user} />
              </Guard>
            ) : (
              <Navigate to="/login" replace />
            ))}
        />
        <Route
          path="/documents"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <DocumentsPage />
              </Guard>
            ) : (
              <Navigate to="/login" replace />
            ))}
        />
        <Route
          path="/d/:publicId"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <PlaceBoxPage />
              </Guard>
            ) : (
              <MarketingShell user={null}>
                <div className="section" style={{ paddingTop: 24, maxWidth: 1120, margin: "0 auto" }}>
                  <Suspense fallback={pageFallback}>
                    <PlaceBoxPage />
                  </Suspense>
                </div>
              </MarketingShell>
            ))}
        />
        <Route
          path="/jobs/:jobId"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <JobPage />
              </Guard>
            ) : (
              <MarketingShell user={null}>
                <div className="section" style={{ paddingTop: 24, maxWidth: 720, margin: "0 auto" }}>
                  <Suspense fallback={pageFallback}>
                    <JobPage />
                  </Suspense>
                </div>
              </MarketingShell>
            ))}
        />
        <Route
          path="/templates"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <TemplatesPage />
              </Guard>
            ) : (
              <Navigate to="/login" replace />
            ))}
        />
        <Route
          path="/settings"
          element={authGate(user ? (
              <Guard user={user} onLogout={logout}>
                <SettingsPage user={user} onUser={setUser} />
              </Guard>
            ) : (
              <Navigate to="/login" replace />
            ))}
        />
        <Route
          path="/admin"
          element={authGate(user && user.role?.toUpperCase() === "ADMIN" ? (
              <Guard user={user} onLogout={logout}>
                <AdminPage />
              </Guard>
            ) : user ? (
              <Navigate to="/dashboard" replace />
            ) : (
              <Navigate to="/login" replace />
            ))}
        />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={user ? <GoNext /> : <ResetPasswordPage onAuth={setUser} />} />
        {(
          [
            ["/van-ban-ky", <EnvelopesPage key="l" />],
            ["/van-ban-ky/moi", user ? <EnvelopeNewPage key="n" user={user} /> : null],
            ["/van-ban-ky/:id", <EnvelopesPage key="d" />],
            ["/van-ban-ky/:id/chung-tu", <AuditPage key="a" owner />],
          ] as [string, React.ReactNode][]
        ).map(([path, page]) => (
          <Route
            key={path}
            path={path}
            element={authGate(user ? (
                <Guard user={user} onLogout={logout}>
                  {page}
                </Guard>
              ) : (
                <Navigate to={`/login?next=${encodeURIComponent(path.includes(":") ? "/van-ban-ky" : path)}`} replace />
              ))}
          />
        ))}
        <Route path="/yeu-cau-ky/*" element={<OldEnvelopeLink />} />
        <Route path="/xac-minh-email" element={<Suspense fallback={pageFallback}><VerifyEmailPage user={user} onUser={setUser} /></Suspense>} />
        <Route path="/xm/:code" element={<Suspense fallback={pageFallback}><VerifyDocPage /></Suspense>} />
        <Route path="/ky/:token" element={<Suspense fallback={pageFallback}><SignRequestPage /></Suspense>} />
        <Route path="/ky/:token/chung-tu" element={<Suspense fallback={pageFallback}><AuditPage owner={false} /></Suspense>} />
        <Route path="/sign-pdf" element={<Pub user={user}><SignPdfPage /></Pub>} />
        <Route path="/faq" element={<Pub user={user}><FaqPage /></Pub>} />
        <Route path="/blog" element={<Pub user={user}><BlogIndexPage /></Pub>} />
        <Route path="/blog/:slug" element={<Pub user={user}><BlogPostPage /></Pub>} />
        <Route path="/signer" element={<Pub user={user}><SignerPage /></Pub>} />
        <Route path="/offline" element={<Pub user={user}><OfflinePage /></Pub>} />
        <Route path="/ky-hop-dong-online" element={<Pub user={user}><DocsServicePage user={user} /></Pub>} />
        <Route path="/terms" element={<Pub user={user}><TermsPage /></Pub>} />
        <Route path="/privacy" element={<Pub user={user}><PrivacyPage /></Pub>} />
        <Route path="*" element={<Pub user={user}><NotFoundPage /></Pub>} />
      </Routes>
    </ToastProvider>
  );
}

/** Links from emails sent before the rename (/yeu-cau-ky/…) keep working. */
function OldEnvelopeLink() {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace(/^\/yeu-cau-ky/, "/van-ban-ky") + search} replace />;
}
