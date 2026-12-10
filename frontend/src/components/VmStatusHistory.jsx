import { useEffect, useState, useCallback } from "react";
import { History, ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { apiFetch } from "../api/client.js";
import { StatusBadge, LIFECYCLE_ACTION_LABELS } from "./StatusBadge.jsx";

const FILTERS = [
  { id: "ALL", label: "All Events" },
  { id: "LIFECYCLE", label: "Lifecycle" },
  { id: "SYNC", label: "OpenNebula Sync" },
  { id: "ERRORS", label: "Errors" },
];

const EVENT_TYPE_LABELS = {
  PROVISIONED: "Provisioned",
  ACTION_REQUESTED: "Action Requested",
  ACTION_COMPLETED: "Action Completed",
  ACTION_FAILED: "Action Failed",
  EXTERNAL_STATE_CHANGE: "External Sync",
  TERMINATED: "Terminated",
};

export function VmStatusHistory({ vm, apiBasePath = "/api/vms" }) {
  const [filter, setFilter] = useState("ALL");
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedIds, setExpandedIds] = useState({});

  const fetchPage = useCallback(
    async (offset = 0, append = false) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const res = await apiFetch(
          `${apiBasePath}/${vm.id}/status-history?filter=${encodeURIComponent(filter)}&limit=20&offset=${offset}`,
        );
        setEvents((prev) => (append ? [...prev, ...res.events] : res.events));
        setTotal(res.total);
        setHasMore(res.hasMore);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [apiBasePath, vm.id, filter],
  );

  // Re-fetch when VM changes, filter changes, or VM status / activeOperation updates
  useEffect(() => {
    fetchPage(0, false);
  }, [fetchPage, vm.status, vm.activeOperation?.id]);

  const toggleExpand = (id) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600" />
            All-Time Status History
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Durable log of lifecycle actions, state changes, and OpenNebula sync
            events ({total} recorded).
          </p>
        </div>

        <div className="inline-flex rounded-lg bg-slate-100 p-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                filter === f.id
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="text-xs text-slate-500 py-6 text-center">
          Loading status history...
        </div>
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
          No status events match this filter.
        </div>
      ) : (
        <div className="relative pl-5 border-l-2 border-slate-200 space-y-4">
          {events.map((ev) => {
            const isExpanded = Boolean(expandedIds[ev.id]);
            const isError =
              ev.eventType === "ACTION_FAILED" || Boolean(ev.failureCode);
            const dotColor = isError
              ? "bg-rose-500"
              : ev.source === "OPENNEBULA_SYNC"
                ? "bg-amber-500"
                : "bg-indigo-600";

            return (
              <div key={ev.id} className="relative">
                <span
                  className={`absolute -left-[27px] top-1.5 w-3 h-3 rounded-full ring-4 ring-white ${dotColor}`}
                />

                <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                        {EVENT_TYPE_LABELS[ev.eventType] || ev.eventType}
                      </span>

                      {ev.action && (
                        <span className="text-[11px] font-medium text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                          {LIFECYCLE_ACTION_LABELS[ev.action]?.verb ||
                            ev.action}
                        </span>
                      )}

                      <div className="inline-flex items-center gap-1.5">
                        {ev.previousStatus &&
                          ev.previousStatus !== ev.newStatus && (
                            <>
                              <StatusBadge status={ev.previousStatus} />
                              <ArrowRight className="w-3 h-3 text-slate-400" />
                            </>
                          )}
                        <StatusBadge status={ev.newStatus} />
                      </div>

                      <span className="text-[11px] text-slate-500">
                        {ev.source === "OPENNEBULA_SYNC"
                          ? "via OpenNebula Sync"
                          : "via Portal"}
                      </span>
                    </div>

                    <span className="text-[11px] text-slate-500">
                      {new Date(ev.createdAt).toLocaleString()}
                    </span>
                  </div>

                  {ev.message && (
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {ev.message}
                    </p>
                  )}

                  {(ev.ipAddress || ev.lcmState) && (
                    <div className="flex flex-wrap gap-3 text-[11px] text-slate-500">
                      {ev.lcmState && (
                        <span>
                          LCM: <code className="font-mono">{ev.lcmState}</code>
                        </span>
                      )}
                      {ev.ipAddress && (
                        <span>
                          IP: <code className="font-mono">{ev.ipAddress}</code>
                        </span>
                      )}
                    </div>
                  )}

                  {ev.failureDetails && (
                    <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          Error Code: {ev.failureCode || "UNKNOWN"}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleExpand(ev.id)}
                          className="font-semibold underline inline-flex items-center gap-0.5"
                        >
                          {isExpanded ? (
                            <>
                              Show less <ChevronUp className="w-3 h-3" />
                            </>
                          ) : (
                            <>
                              See diagnostics{" "}
                              <ChevronDown className="w-3 h-3" />
                            </>
                          )}
                        </button>
                      </div>
                      {isExpanded && (
                        <pre className="p-2 rounded bg-slate-900 text-rose-200 font-mono text-[11px] overflow-x-auto whitespace-pre-wrap break-all max-h-48 overflow-y-auto">
                          {ev.failureDetails}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasMore && (
        <div className="text-center pt-2">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => fetchPage(events.length, true)}
            className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
          >
            {loadingMore ? "Loading..." : "Load older events"}
          </button>
        </div>
      )}
    </div>
  );
}
