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

  const isAdmin = user.role === "ADMIN";

  return (
    <Layout activeTab={activeTab} onNavigate={setActiveTab}>
      {activeTab === "dashboard" && <DashboardPage onNavigate={setActiveTab} />}
      {activeTab === "catalog" && <CatalogPage onNavigate={setActiveTab} />}
      {activeTab === "create-vm" && <CreateVmPage onNavigate={setActiveTab} />}
      {activeTab === "activity" && <ActivityPage onNavigate={setActiveTab} />}
      {activeTab === "my-vms" && <MyVmsPage onNavigate={setActiveTab} />}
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
          <DashboardPage onNavigate={setActiveTab} />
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
          <DashboardPage onNavigate={setActiveTab} />
        ))}
      {activeTab === "admin-vms" &&
        (isAdmin ? (
          <AdminVmsPage
            initialUserId={adminVmUserFilter}
            initialVmId={adminSelectedVmId}
            onClearInitialSelection={() => setAdminSelectedVmId(null)}
          />
        ) : (
          <DashboardPage onNavigate={setActiveTab} />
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
