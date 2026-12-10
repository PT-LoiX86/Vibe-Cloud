import { useEffect, useState, useCallback } from "react";
import {
  Server,
  RefreshCw,
  ArrowLeft,
  ChevronRight,
  Square,
  PowerOff,
  Trash2,
  AlertTriangle,
  Cpu,
  MemoryStick,
  HardDrive,
  User,
  Search,
} from "lucide-react";
import { apiFetch } from "../../api/client.js";
import {
  StatusBadge,
  LIFECYCLE_ACTION_LABELS,
} from "../../components/StatusBadge.jsx";
import { VmMonitoringPanel } from "../../components/VmMonitoringPanel.jsx";
import { VmStatusHistory } from "../../components/VmStatusHistory.jsx";

export function AdminVmsPage({
  initialUserId = "",
  initialVmId = null,
  onClearInitialSelection,
}) {
  const [users, setUsers] = useState([]);
  const [vms, setVms] = useState([]);
  const [userFilter, setUserFilter] = useState(initialUserId || "");
  const [statusFilter, setStatusFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedVmId, setSelectedVmId] = useState(initialVmId || null);
  const [loading, setLoading] = useState(true);
  const [submittingVmId, setSubmittingVmId] = useState(null);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [confirmModal, setConfirmModal] = useState(null); // { vm, action }
  const [confirmNameInput, setConfirmNameInput] = useState("");

  useEffect(() => {
    if (initialUserId !== undefined) {
      setUserFilter(initialUserId);
    }
  }, [initialUserId]);

  useEffect(() => {
    if (initialVmId) {
      setSelectedVmId(initialVmId);
    }
  }, [initialVmId]);

  useEffect(() => {
    apiFetch("/api/admin/users")
      .then((d) => setUsers(d.users || []))
      .catch(() => {});
  }, []);

  const loadVms = useCallback(
    (silent = false) => {
      if (!silent) setLoading(true);
      const params = new URLSearchParams();
      if (userFilter) params.set("userId", userFilter);
      if (statusFilter) params.set("status", statusFilter);
      const qs = params.toString();

      apiFetch(`/api/admin/vms${qs ? `?${qs}` : ""}`)
        .then((d) => setVms(d.virtualMachines || []))
        .catch((err) => setActionError(err.message))
        .finally(() => {
          if (!silent) setLoading(false);
        });
    },
    [userFilter, statusFilter],
  );

  useEffect(() => {
    loadVms(false);
  }, [loadVms]);

  useEffect(() => {
    const hasActiveTransition = vms.some((v) => Boolean(v.activeOperation));
    const interval = hasActiveTransition ? 3000 : 15000;
    const timer = setInterval(() => loadVms(true), interval);
    return () => clearInterval(timer);
  }, [vms, loadVms]);

  const dispatchEmergencyAction = async (vm, action) => {
    setActionError("");
    setActionNotice("");
    setSubmittingVmId(vm.id);
    try {
      await apiFetch(`/api/admin/vms/${vm.id}/actions`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      setActionNotice(
        `${LIFECYCLE_ACTION_LABELS[action]?.verb || action} command queued for "${vm.name}" (ONE #${vm.opennebulaVmId}).`,
      );
      await loadVms(true);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setSubmittingVmId(null);
      setConfirmModal(null);
      setConfirmNameInput("");
    }
  };

  const requestAction = (vm, action) => {
    if (["FORCE_STOP", "TERMINATE"].includes(action)) {
      setConfirmNameInput("");
      setConfirmModal({ vm, action });
      return;
    }
    dispatchEmergencyAction(vm, action);
  };

  const renderConfirmModal = () => {
    if (!confirmModal) return null;
    const isTerminate = confirmModal.action === "TERMINATE";

    return (
      <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-rose-50 text-rose-600 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {isTerminate
                  ? `Permanently Terminate "${confirmModal.vm.name}"?`
                  : `Confirm Emergency Force Stop on "${confirmModal.vm.name}"`}
              </h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                {isTerminate
                  ? `This will permanently delete @${confirmModal.vm.user?.username}'s virtual machine (ONE #${confirmModal.vm.opennebulaVmId}), wipe its root disk, and release user quota. This cannot be undone.`
                  : `This will immediately cut power to @${confirmModal.vm.user?.username}'s virtual machine without graceful guest shutdown and may cause unsaved data loss.`}
              </p>
            </div>
          </div>

          {isTerminate && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Type{" "}
                <code className="bg-slate-100 px-1.5 py-0.5 rounded font-mono">
                  {confirmModal.vm.name}
                </code>{" "}
                to confirm:
              </label>
              <input
                type="text"
                value={confirmNameInput}
                onChange={(e) => setConfirmNameInput(e.target.value)}
                placeholder={confirmModal.vm.name}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-rose-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setConfirmModal(null);
                setConfirmNameInput("");
              }}
              className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                submittingVmId === confirmModal.vm.id ||
                (isTerminate && confirmNameInput !== confirmModal.vm.name)
              }
              onClick={() =>
                dispatchEmergencyAction(confirmModal.vm, confirmModal.action)
              }
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {submittingVmId === confirmModal.vm.id
                ? "Submitting..."
                : isTerminate
                  ? "Confirm Terminate"
                  : "Confirm Force Stop"}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const selectedVm = vms.find((v) => v.id === selectedVmId) || null;

  // Admin VM Drilldown View
  if (selectedVm) {
    const activeOp = selectedVm.activeOperation;
    const isBusy = Boolean(activeOp) || submittingVmId === selectedVm.id;
    const isTerminated = selectedVm.status === "TERMINATED";
    const isActive = selectedVm.status === "ACTIVE";

    const badgeStatus = activeOp ? activeOp.status : selectedVm.status;
    const badgeLabel = activeOp
      ? LIFECYCLE_ACTION_LABELS[activeOp.action]?.transitional
      : null;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedVmId(null);
              setActionError("");
              setActionNotice("");
              if (onClearInitialSelection) onClearInitialSelection();
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to All User VMs
          </button>

          <button
            type="button"
            onClick={() => loadVms(true)}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync Status
          </button>
        </div>

        {actionNotice && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
            {actionNotice}
          </div>
        )}
        {actionError && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
            {actionError}
          </div>
        )}

        {/* VM & Owner Summary Card */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-bold text-slate-900">
                  {selectedVm.name}
                </h1>
                <StatusBadge status={badgeStatus} customLabel={badgeLabel} />
                <span className="text-xs font-mono text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                  ONE ID #{selectedVm.opennebulaVmId}
                </span>
                <span className="text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                  <User className="w-3 h-3" />@{selectedVm.user?.username} (
                  {selectedVm.user?.email})
                </span>
              </div>
              <p className="text-xs text-slate-500">
                {selectedVm.operatingSystem?.name}
                {selectedVm.ipAddress && isActive && (
                  <>
                    {" "}
                    • IP:{" "}
                    <code className="font-mono text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded">
                      {selectedVm.ipAddress}
                    </code>
                  </>
                )}
                {selectedVm.lastSyncedAt && (
                  <>
                    {" "}
                    • Last synced:{" "}
                    {new Date(selectedVm.lastSyncedAt).toLocaleTimeString()}
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
            <div className="bg-slate-50 rounded-xl p-3.5 flex items-center gap-3">
              <Cpu className="w-5 h-5 text-indigo-600 shrink-0" />
              <div>
                <div className="text-[11px] text-slate-500">Compute</div>
                <div className="text-sm font-bold text-slate-900">
                  {selectedVm.vcpu} vCPU ({selectedVm.cpuCapacity} units)
                </div>
              </div>
            </div>
            <div className="bg-slate-50 rounded-xl p-3.5 flex items-center gap-3">
              <MemoryStick className="w-5 h-5 text-indigo-600 shrink-0" />
              <div>
                <div className="text-[11px] text-slate-500">Memory</div>
                <div className="text-sm font-bold text-slate-900">
                  {selectedVm.memoryMb} MB RAM
                </div>
              </div>
            </div>
            <div className="bg-slate-50 rounded-xl p-3.5 flex items-center gap-3">
              <HardDrive className="w-5 h-5 text-indigo-600 shrink-0" />
              <div>
                <div className="text-[11px] text-slate-500">Root Storage</div>
                <div className="text-sm font-bold text-slate-900">
                  {selectedVm.rootDiskGb} GB Disk
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Admin Emergency Controls */}
        {!isTerminated && (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Administrator Emergency Controls
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All administrative power and termination actions are recorded in
                the VM&apos;s status history and audit log.
              </p>
            </div>

            {activeOp && (
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-800 flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>
                  Operation in progress:{" "}
                  <strong>
                    {LIFECYCLE_ACTION_LABELS[activeOp.action]?.transitional ||
                      activeOp.action}
                  </strong>
                  . Controls will re-enable once OpenNebula confirms the new
                  state.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              {isActive && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => requestAction(selectedVm, "STOP")}
                    className="px-3.5 py-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-900 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => requestAction(selectedVm, "FORCE_STOP")}
                    className="px-3.5 py-2 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-800 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    Force Stop
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={isBusy}
                onClick={() => requestAction(selectedVm, "TERMINATE")}
                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 sm:ml-auto"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Terminate VM
              </button>
            </div>
          </div>
        )}

        {/* Reuse Slice 2 Telemetry & All-Time Status History Components */}
        <VmMonitoringPanel vm={selectedVm} apiBasePath="/api/admin/vms" />
        <VmStatusHistory vm={selectedVm} apiBasePath="/api/admin/vms" />

        {renderConfirmModal()}
      </div>
    );
  }

  // Fleet List View
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredVms = vms.filter((vm) => {
    if (!normalizedSearch) return true;
    return (
      vm.name.toLowerCase().includes(normalizedSearch) ||
      String(vm.opennebulaVmId).includes(normalizedSearch) ||
      (vm.ipAddress && vm.ipAddress.toLowerCase().includes(normalizedSearch)) ||
      (vm.user?.username &&
        vm.user.username.toLowerCase().includes(normalizedSearch))
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            User VMs &amp; Telemetry
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Monitor resource usage across all tenant virtual machines or perform
            emergency power actions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadVms(false)}
          className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {/* Filters Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by VM name, @owner, IP, or ONE ID..."
            className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
          />
        </div>

        <select
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
        >
          <option value="">All Users</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              @{u.username} ({u.email})
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
        >
          <option value="">Active &amp; Stopped</option>
          <option value="ACTIVE">Running (ACTIVE)</option>
          <option value="STOPPED">Stopped / Undeployed</option>
          <option value="ERROR">Error</option>
          <option value="TERMINATED">Terminated</option>
        </select>
      </div>

      {actionNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {actionNotice}
        </div>
      )}
      {actionError && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {actionError}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">
          Loading fleet virtual machines...
        </div>
      ) : filteredVms.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-2">
          <Server className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm text-slate-600">
            No virtual machines match the current filter.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-5 py-3">Virtual Machine</th>
                  <th className="px-5 py-3">Owner</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Live CPU / RAM</th>
                  <th className="px-5 py-3">Network / Disk</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredVms.map((vm) => {
                  const activeOp = vm.activeOperation;
                  const isTerminated = vm.status === "TERMINATED";
                  const isActive = vm.status === "ACTIVE";
                  const isBusy = Boolean(activeOp) || submittingVmId === vm.id;
                  const m = vm.latestMetrics;

                  const badgeStatus = activeOp ? activeOp.status : vm.status;
                  const badgeLabel = activeOp
                    ? LIFECYCLE_ACTION_LABELS[activeOp.action]?.transitional
                    : null;

                  return (
                    <tr
                      key={vm.id}
                      className={`hover:bg-slate-50/80 ${isTerminated ? "opacity-65" : ""}`}
                    >
                      <td className="px-5 py-4">
                        <button
                          type="button"
                          onClick={() => {
                            setActionError("");
                            setActionNotice("");
                            setSelectedVmId(vm.id);
                          }}
                          className="text-left group"
                        >
                          <div className="font-semibold text-slate-900 group-hover:text-indigo-600">
                            {vm.name}
                          </div>
                          <div className="text-xs font-mono text-slate-500">
                            ONE #{vm.opennebulaVmId} • {vm.vcpu} vCPU •{" "}
                            {vm.memoryMb} MB
                            {vm.ipAddress && isActive
                              ? ` • ${vm.ipAddress}`
                              : ""}
                          </div>
                        </button>
                      </td>

                      <td className="px-5 py-4 text-xs text-slate-700">
                        <div className="font-medium">@{vm.user?.username}</div>
                        <div className="text-slate-400">{vm.user?.email}</div>
                      </td>

                      <td className="px-5 py-4">
                        <StatusBadge
                          status={badgeStatus}
                          customLabel={badgeLabel}
                        />
                      </td>

                      <td className="px-5 py-4 text-xs text-slate-700">
                        {m && isActive ? (
                          <div>
                            <span className="font-semibold text-indigo-700">
                              {m.cpuNormalizedPct}% CPU
                            </span>{" "}
                            • {m.memoryUsedMb} MB ({m.memoryUsedPct}%)
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="px-5 py-4 text-xs font-mono text-slate-600">
                        {m && isActive ? (
                          <div className="space-y-0.5">
                            <div>
                              Net: ↓{m.netRxKbps} ↑{m.netTxKbps} KB/s
                            </div>
                            <div>
                              Disk: R{m.diskRdKbps} W{m.diskWrKbps} KB/s
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 font-sans">—</span>
                        )}
                      </td>

                      <td className="px-5 py-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setActionError("");
                              setActionNotice("");
                              setSelectedVmId(vm.id);
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 hover:border-indigo-300 hover:bg-indigo-50 text-xs font-semibold text-indigo-700 inline-flex items-center gap-1"
                          >
                            Monitor
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>

                          {isActive && !isTerminated && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => requestAction(vm, "FORCE_STOP")}
                              title="Emergency Force Stop"
                              className="p-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-800"
                            >
                              <PowerOff className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {!isTerminated && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => requestAction(vm, "TERMINATE")}
                              title="Terminate VM"
                              className="p-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {renderConfirmModal()}
    </div>
  );
}
