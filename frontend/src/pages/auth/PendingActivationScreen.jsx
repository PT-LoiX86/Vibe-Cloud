import { Clock, LogOut, RefreshCw, Ban } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { StatusBadge } from "../../components/StatusBadge.jsx";

export function PendingActivationScreen() {
  const { user, logout, refreshMe } = useAuth();
  const status = user?.accountStatus;
  const isBlocked = status === "SUSPENDED" || status === "REJECTED";

  const title =
    status === "SUSPENDED"
      ? "Your account has been suspended"
      : status === "REJECTED"
        ? "Account registration was rejected"
        : "Your email is verified!";

  const description =
    status === "SUSPENDED"
      ? "Your access to the portal is currently suspended. Please contact your administrator to restore access."
      : status === "REJECTED"
        ? user?.rejectionReason ||
          "Your registration request was declined by an administrator."
        : "Your account is currently awaiting administrator activation. Once approved, your OpenNebula workspace will be created automatically and you will be able to launch virtual machines.";

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="max-w-lg w-full bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-5">
        <div
          className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto ${
            isBlocked
              ? "bg-rose-50 text-rose-600"
              : "bg-amber-50 text-amber-600"
          }`}
        >
          {isBlocked ? (
            <Ban className="w-6 h-6" />
          ) : (
            <Clock className="w-6 h-6" />
          )}
        </div>
        <div className="space-y-2">
          <StatusBadge status={status} />
          <h1 className="text-xl font-bold text-slate-900">{title}</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Hello <span className="font-semibold">@{user?.username}</span> —{" "}
            {description}
          </p>
        </div>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            onClick={refreshMe}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            Check Status
          </button>
          <button
            onClick={logout}
            className="px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium inline-flex items-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
