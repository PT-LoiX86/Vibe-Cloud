import { useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext.jsx";
import { AuthScreen } from "./pages/auth/AuthScreen.jsx";
import { PendingActivationScreen } from "./pages/auth/PendingActivationScreen.jsx";
import { Layout } from "./components/Layout.jsx";
import { DashboardPage } from "./pages/user/DashboardPage.jsx";
import { CatalogPage } from "./pages/user/CatalogPage.jsx";
import { CreateVmPage } from "./pages/user/CreateVmPage.jsx";
import { ActivityPage } from "./pages/user/ActivityPage.jsx";
import { MyVmsPage } from "./pages/user/MyVmsPage.jsx";
import { ProfilePage } from "./pages/user/ProfilePage.jsx";
import { AdminUsersPage } from "./pages/admin/AdminUsersPage.jsx";
import { AdminResourcesPage } from "./pages/admin/AdminResourcesPage.jsx";
import { AdminActivityPage } from "./pages/admin/AdminActivityPage.jsx";
import { AdminVmsPage } from "./pages/admin/AdminVmsPage.jsx";
import { VmConsolePopupPage } from "./pages/user/VmConsolePopupPage.jsx";

function PortalShell() {
  const { user, loading } = useAuth();
  const [activeTab, setActiveTab] = useState("dashboard");
  const [adminVmUserFilter, setAdminVmUserFilter] = useState("");
  const [adminSelectedVmId, setAdminSelectedVmId] = useState(null);

  useEffect(() => {
    setActiveTab("dashboard");
  }, [user?.id]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Loading portal...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  if (user.accountStatus !== "ACTIVE") {
    return <PendingActivationScreen />;
  }

  const consoleVmId = new URLSearchParams(window.location.search).get(
    "consoleVmId",
  );
  if (consoleVmId) {
    return <VmConsolePopupPage vmId={consoleVmId} />;
  }

  const isAdmin = user.role === "ADMIN";

  const handleNavigate = (tab) => {
    if (tab !== "admin-vms") {
      setAdminVmUserFilter("");
      setAdminSelectedVmId(null);
    } else {
      setAdminVmUserFilter("");
      setAdminSelectedVmId(null);
    }
    setActiveTab(tab);
  };

  return (
    <Layout activeTab={activeTab} onNavigate={handleNavigate}>
      {activeTab === "dashboard" && (
        <DashboardPage onNavigate={handleNavigate} />
      )}
      {activeTab === "catalog" && <CatalogPage onNavigate={handleNavigate} />}
      {activeTab === "create-vm" && (
        <CreateVmPage onNavigate={handleNavigate} />
      )}
      {activeTab === "activity" && <ActivityPage onNavigate={handleNavigate} />}
      {activeTab === "my-vms" && <MyVmsPage onNavigate={handleNavigate} />}
      {activeTab === "profile" && <ProfilePage />}

      {activeTab === "admin-users" &&
        (isAdmin ? (
          <AdminUsersPage
            onViewUserVms={(userId) => {
              setAdminSelectedVmId(null);
              setAdminVmUserFilter(userId);
              setActiveTab("admin-vms");
            }}
          />
        ) : (
          <DashboardPage onNavigate={handleNavigate} />
        ))}
      {activeTab === "admin-resources" &&
        (isAdmin ? (
          <AdminResourcesPage
            onInspectVm={(vmId, ownerId) => {
              setAdminVmUserFilter(ownerId || "");
              setAdminSelectedVmId(vmId);
              setActiveTab("admin-vms");
            }}
          />
        ) : (
          <DashboardPage onNavigate={handleNavigate} />
        ))}
      {activeTab === "admin-vms" &&
        (isAdmin ? (
          <AdminVmsPage
            initialUserId={adminVmUserFilter}
            initialVmId={adminSelectedVmId}
            onClearInitialSelection={() => setAdminSelectedVmId(null)}
          />
        ) : (
          <DashboardPage onNavigate={handleNavigate} />
        ))}
      {activeTab === "admin-activity" &&
        (isAdmin ? (
          <AdminActivityPage />
        ) : (
          <DashboardPage onNavigate={handleNavigate} />
        ))}
    </Layout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <PortalShell />
    </AuthProvider>
  );
}
