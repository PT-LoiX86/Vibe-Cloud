import { useEffect, useState, useCallback } from "react";
import {
  Cpu,
  MemoryStick,
  Server,
  Activity,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { apiFetch } from "../../api/client.js";
import { QuotaBar } from "../../components/QuotaBar.jsx";

const RANGES = [
  { id: "15m", label: "15m" },
  { id: "1h", label: "1h" },
  { id: "6h", label: "6h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "all", label: "All Time" },
];

function formatAxisTime(isoString, range) {
  const d = new Date(isoString);
  if (range === "7d" || range === "all") {
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AdminResourcesPage({ onInspectVm }) {
  const [range, setRange] = useState("1h");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    (silent = false) => {
      if (!silent) setLoading(true);
      apiFetch(
        `/api/admin/monitoring/system?range=${encodeURIComponent(range)}`,
      )
        .then((res) => {
          setData(res);
          setError("");
        })
        .catch((err) => setError(err.message))
        .finally(() => {
          if (!silent) setLoading(false);
        });
    },
    [range],
  );

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => load(true), 15000);
    return () => clearInterval(timer);
  }, [load]);

  if (error && !data) {
    return (
      <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm">
        {error}
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="text-sm text-slate-500">
        Loading OpenNebula system &amp; fleet telemetry...
      </div>
    );
  }

  const summary = data.summary || {};
  const fleet = data.fleet || {};
  const hostSeries = data.hostSeries || [];
  const topConsumers = data.topConsumers || [];

  const totalCpu = summary.totalCpuUnits || 1;
  const allocCpuPct = Math.round(
    ((summary.allocatedCpuUnits || 0) / totalCpu) * 100,
  );
  const physCpuPct = Math.round(((summary.usedCpuUnits || 0) / totalCpu) * 100);

  const totalMem = summary.totalMemoryMb || 1;
  const allocMemPct = Math.round(
    ((summary.allocatedMemoryMb || 0) / totalMem) * 100,
  );
  const physMemPct = Math.round(((summary.usedMemoryMb || 0) / totalMem) * 100);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            System &amp; Infrastructure Monitoring
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Live OpenNebula 7.4 hypervisor utilization, scheduler allocations,
            and fleet-wide VM metrics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-200/70 p-1">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                  range === r.id
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => load(true)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Top 4 System KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">Host CPU Load</span>
            <Cpu className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {physCpuPct}%{" "}
            <span className="text-xs font-normal text-slate-500">physical</span>
          </div>
          <div className="text-xs text-slate-500">
            Scheduled: {summary.allocatedCpuUnits}/{summary.totalCpuUnits} units
            ({allocCpuPct}%)
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">Host Memory Usage</span>
            <MemoryStick className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {physMemPct}%{" "}
            <span className="text-xs font-normal text-slate-500">
              ({summary.usedMemoryMb} MB)
            </span>
          </div>
          <div className="text-xs text-slate-500">
            Allocated to VMs: {summary.allocatedMemoryMb}/
            {summary.totalMemoryMb} MB ({allocMemPct}%)
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">Fleet Virtual Machines</span>
            <Server className="w-4 h-4 text-sky-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {fleet.ACTIVE ?? 0}{" "}
            <span className="text-xs font-normal text-slate-500">
              running / {fleet.TOTAL_NON_TERMINATED ?? 0} active
            </span>
          </div>
          <div className="text-xs text-slate-500">
            {fleet.STOPPED ?? 0} stopped • {fleet.ERROR ?? 0} error •{" "}
            {fleet.activeUsersCount ?? 0} users
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">Aggregate Fleet I/O</span>
            <Activity className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-sm font-bold text-slate-900 pt-1">
            Net: ↓ {fleet.totalNetRxKbps ?? 0} · ↑ {fleet.totalNetTxKbps ?? 0}{" "}
            KB/s
          </div>
          <div className="text-xs text-slate-500">
            Disk: R {fleet.totalDiskRdKbps ?? 0} · W{" "}
            {fleet.totalDiskWrKbps ?? 0} KB/s
          </div>
        </div>
      </div>

      {/* Host Historical Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Hypervisor CPU: Physical vs. Scheduled (%)
            </h2>
            <p className="text-xs text-slate-500">
              Compares actual host CPU load against VM vCPU capacity committed
              by OpenNebula.
            </p>
          </div>
          {hostSeries.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-400">
              No host telemetry samples in this range yet.
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hostSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="sampledAt"
                    tickFormatter={(v) => formatAxisTime(v, range)}
                    tick={{ fontSize: 10, fill: "#64748b" }}
                    minTickGap={28}
                  />
                  <YAxis
                    domain={[0, 100]}
                    unit="%"
                    tick={{ fontSize: 10, fill: "#64748b" }}
                    width={36}
                  />
                  <Tooltip
                    labelFormatter={(v) => new Date(v).toLocaleString()}
                    formatter={(v, name) => [`${v}%`, name]}
                    contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Area
                    type="monotone"
                    dataKey="allocatedCpuPct"
                    name="Scheduled (%)"
                    stroke="#818cf8"
                    fill="#e0e7ff"
                    fillOpacity={0.35}
                    strokeWidth={2}
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="usedCpuPct"
                    name="Physical Used (%)"
                    stroke="#4f46e5"
                    fill="#c7d2fe"
                    fillOpacity={0.5}
                    strokeWidth={2}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Hypervisor RAM: Physical vs. Allocated (MB)
            </h2>
            <p className="text-xs text-slate-500">
              Host capacity: {summary.totalMemoryMb ?? 0} MB total
            </p>
          </div>
          {hostSeries.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-400">
              No host telemetry samples in this range yet.
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hostSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="sampledAt"
                    tickFormatter={(v) => formatAxisTime(v, range)}
                    tick={{ fontSize: 10, fill: "#64748b" }}
                    minTickGap={28}
                  />
                  <YAxis
                    domain={[0, summary.totalMemoryMb || "auto"]}
                    tick={{ fontSize: 10, fill: "#64748b" }}
                    width={46}
                  />
                  <Tooltip
                    labelFormatter={(v) => new Date(v).toLocaleString()}
                    formatter={(v, name) => [`${v} MB`, name]}
                    contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Area
                    type="monotone"
                    dataKey="allocatedMemoryMb"
                    name="Allocated to VMs (MB)"
                    stroke="#34d399"
                    fill="#d1fae5"
                    fillOpacity={0.35}
                    strokeWidth={2}
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="usedMemoryMb"
                    name="Physical Used (MB)"
                    stroke="#059669"
                    fill="#a7f3d0"
                    fillOpacity={0.5}
                    strokeWidth={2}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Top Active VM Resource Consumers */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-800">
              Top Active VM Resource Consumers
            </h2>
            <p className="text-xs text-slate-500">
              Click any VM to inspect its full 4-chart telemetry and status
              history.
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Virtual Machine</th>
                <th className="px-5 py-3">Owner</th>
                <th className="px-5 py-3">CPU</th>
                <th className="px-5 py-3">Memory</th>
                <th className="px-5 py-3">Network (RX / TX)</th>
                <th className="px-5 py-3">Disk (R / W)</th>
                <th className="px-5 py-3 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {topConsumers.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-8 text-center text-xs text-slate-500"
                  >
                    No running virtual machines with active telemetry right now.
                  </td>
                </tr>
              ) : (
                topConsumers.map((item) => (
                  <tr key={item.vmId} className="hover:bg-slate-50/80">
                    <td className="px-5 py-3.5">
                      <div className="font-semibold text-slate-900">
                        {item.vmName}
                      </div>
                      <div className="text-xs font-mono text-slate-500">
                        ONE #{item.opennebulaVmId}
                        {item.ipAddress ? ` • ${item.ipAddress}` : ""}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-slate-700">
                      @{item.owner?.username}
                    </td>
                    <td className="px-5 py-3.5 text-xs font-semibold text-indigo-700">
                      {item.metrics.cpuNormalizedPct}%
                    </td>
                    <td className="px-5 py-3.5 text-xs text-slate-700">
                      {item.metrics.memoryUsedMb} / {item.memoryMb} MB (
                      {item.metrics.memoryUsedPct}%)
                    </td>
                    <td className="px-5 py-3.5 text-xs font-mono text-slate-600">
                      ↓ {item.metrics.netRxKbps} · ↑ {item.metrics.netTxKbps}{" "}
                      KB/s
                    </td>
                    <td className="px-5 py-3.5 text-xs font-mono text-slate-600">
                      R {item.metrics.diskRdKbps} · W {item.metrics.diskWrKbps}{" "}
                      KB/s
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      {onInspectVm && (
                        <button
                          type="button"
                          onClick={() => onInspectVm(item.vmId, item.owner?.id)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-300 hover:border-indigo-300 hover:bg-indigo-50 text-xs font-semibold text-indigo-700 inline-flex items-center gap-1"
                        >
                          Metrics
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* KVM Hosts & Datastore Capacity Bars */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-800">KVM Hosts</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.hosts.map((h) => (
            <div
              key={h.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4"
            >
              <div className="flex justify-between items-center">
                <span className="font-bold text-slate-900">
                  {h.name} (Host #{h.id})
                </span>
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                  {h.stateLabel} • {h.runningVms} VMs
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <QuotaBar
                  label="Physical RAM Used"
                  used={h.usedMemoryMb}
                  limit={h.totalMemoryMb}
                  unit="MB"
                />
                <QuotaBar
                  label="Scheduled RAM"
                  used={h.allocatedMemoryMb}
                  limit={h.totalMemoryMb}
                  unit="MB"
                />
                <QuotaBar
                  label="Physical CPU Used"
                  used={h.usedCpuUnits}
                  limit={h.totalCpuUnits}
                  unit="units"
                />
                <QuotaBar
                  label="Scheduled CPU"
                  used={h.allocatedCpuUnits}
                  limit={h.totalCpuUnits}
                  unit="units"
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-800">Datastores</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {data.datastores.map((ds) => (
            <div
              key={ds.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3"
            >
              <div className="flex justify-between items-center">
                <span className="font-bold text-slate-900">
                  {ds.name} (#{ds.id})
                </span>
                <span className="text-xs font-mono text-slate-500">
                  {ds.type}
                </span>
              </div>
              <QuotaBar
                label="Storage Used"
                used={Math.round(ds.usedMb / 1024)}
                limit={Math.round(ds.totalMb / 1024)}
                unit="GB"
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
