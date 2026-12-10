import { useEffect, useState, useCallback } from "react";
import { RefreshCw, ChevronDown, ChevronUp } from "lucide-react";
import { apiFetch } from "../../api/client.js";
import {
  StatusBadge,
  LIFECYCLE_ACTION_LABELS,
} from "../../components/StatusBadge.jsx";

export function AdminActivityPage() {
  const [operations, setOperations] = useState([]);
  const [lifecycleOps, setLifecycleOps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedIds, setExpandedIds] = useState({});

  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true);
    apiFetch("/api/admin/provisioning-operations")
      .then((d) => {
        setOperations(d.operations || []);
        setLifecycleOps(d.lifecycleOperations || []);
        setError("");
      })
      .catch((err) => setError(err.message))
      .finally(() => {
        if (!silent) setLoading(false);
      });
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    const hasActiveWork =
      operations.some((op) =>
        ["PENDING", "SUBMITTING", "PROVISIONING"].includes(op.status),
      ) ||
      lifecycleOps.some((op) =>
        ["PENDING", "SUBMITTING", "IN_PROGRESS"].includes(op.status),
      );

    const timer = setInterval(() => load(true), hasActiveWork ? 4000 : 15000);
    return () => clearInterval(timer);
  }, [operations, lifecycleOps, load]);

  const toggleExpand = (id) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  if (loading) {
    return (
      <div className="text-sm text-slate-500">
        Loading deployment and lifecycle activity...
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            All User Deployments &amp; Activity
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Monitor active or failed VM builds and recent power or emergency
            actions across all users.
          </p>
        </div>

        <button
          type="button"
          onClick={() => load(false)}
          className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Table 1: Provisioning Builds (in-flight and failed VM creations) */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-slate-800">
            Provisioning Queue &amp; Failed Builds
          </h2>
          <p className="text-xs text-slate-500">
            Completed builds automatically clear once promoted to active VMs;
            failed builds remain here for troubleshooting.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-5 py-3">VM Name</th>
                  <th className="px-5 py-3">Owner</th>
                  <th className="px-5 py-3">Spec</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {operations.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-5 py-8 text-center text-xs text-slate-500"
                    >
                      No active or failed provisioning operations.
                    </td>
                  </tr>
                ) : (
                  operations.map((op) => {
                    const isExpanded = Boolean(expandedIds[op.id]);
                    return (
                      <tr
                        key={op.id}
                        className="hover:bg-slate-50/70 align-top"
                      >
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-slate-900">
                            {op.requestedName}
                          </div>
                          {op.opennebulaVmId !== null && (
                            <div className="text-xs font-mono text-slate-500">
                              ONE ID #{op.opennebulaVmId}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-700">
                          @{op.user?.username || "unknown"}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600">
                          {op.operatingSystem?.name} • {op.vcpu} vCPU,{" "}
                          {op.memoryMb} MB, {op.rootDiskGb} GB
                        </td>
                        <td className="px-5 py-3.5 space-y-1.5">
                          <StatusBadge status={op.status} />
                          {op.failureMessage && (
                            <div className="text-xs text-rose-700 max-w-md">
                              <button
                                type="button"
                                onClick={() => toggleExpand(op.id)}
                                className="font-semibold underline inline-flex items-center gap-0.5"
                              >
                                {op.failureCode || "Error details"}{" "}
                                {isExpanded ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                              {isExpanded && (
                                <pre className="mt-1.5 p-2 rounded bg-slate-900 text-rose-200 font-mono text-[11px] whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                                  {op.failureMessage}
                                </pre>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-500">
                          {new Date(op.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Table 2: Recent VM Power & Emergency Actions */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-slate-800">
            Recent Power &amp; Emergency Actions
          </h2>
          <p className="text-xs text-slate-500">
            Start, stop, reboot, and emergency force-stop operations across user
            virtual machines.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-5 py-3">Action</th>
                  <th className="px-5 py-3">Virtual Machine</th>
                  <th className="px-5 py-3">Owner</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Requested</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lifecycleOps.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-5 py-8 text-center text-xs text-slate-500"
                    >
                      No recent power or lifecycle actions recorded.
                    </td>
                  </tr>
                ) : (
                  lifecycleOps.map((op) => {
                    const isExpanded = Boolean(expandedIds[op.id]);
                    const actionLabel =
                      LIFECYCLE_ACTION_LABELS[op.action]?.verb || op.action;

                    return (
                      <tr
                        key={op.id}
                        className="hover:bg-slate-50/70 align-top"
                      >
                        <td className="px-5 py-3.5">
                          <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700">
                            {actionLabel}
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-slate-900">
                            {op.virtualMachine?.name ||
                              `VM #${op.opennebulaVmId}`}
                          </div>
                          <div className="text-xs font-mono text-slate-500">
                            ONE ID #{op.opennebulaVmId}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-700">
                          @{op.user?.username || "unknown"}
                        </td>
                        <td className="px-5 py-3.5 space-y-1.5">
                          <StatusBadge status={op.status} />
                          {op.failureMessage && (
                            <div className="text-xs text-rose-700 max-w-md">
                              <button
                                type="button"
                                onClick={() => toggleExpand(op.id)}
                                className="font-semibold underline inline-flex items-center gap-0.5"
                              >
                                {op.failureCode || "Error details"}{" "}
                                {isExpanded ? (
                                  <ChevronUp className="w-3 h-3" />
                                ) : (
                                  <ChevronDown className="w-3 h-3" />
                                )}
                              </button>
                              {isExpanded && (
                                <pre className="mt-1.5 p-2 rounded bg-slate-900 text-rose-200 font-mono text-[11px] whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                                  {op.failureMessage}
                                </pre>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-500">
                          {new Date(op.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
