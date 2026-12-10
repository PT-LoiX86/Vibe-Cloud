import { useEffect, useState, useCallback } from "react";
import {
  Activity,
  Cpu,
  MemoryStick,
  Network,
  HardDrive,
  RefreshCw,
  Info,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { apiFetch } from "../api/client.js";

const RANGES = [
  { id: "15m", label: "15m" },
  { id: "1h", label: "1h" },
  { id: "6h", label: "6h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "all", label: "All Time" },
];

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = Number(bytes);
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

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

function ChartCard({ title, subtitle, rightSlot = null, children, empty }) {
  return (
    <div className="bg-slate-50/70 border border-slate-200 rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold text-slate-800">{title}</h3>
          {subtitle && (
            <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>
          )}
        </div>
        {rightSlot}
      </div>
      {empty ? (
        <div className="h-48 flex items-center justify-center text-xs text-slate-400">
          No telemetry samples in this time window yet.
        </div>
      ) : (
        <div className="h-48 w-full">{children}</div>
      )}
    </div>
  );
}

export function VmMonitoringPanel({ vm, apiBasePath = "/api/vms" }) {
  const [range, setRange] = useState("1h");
  const [diskMode, setDiskMode] = useState("throughput"); // 'throughput' | 'iops'
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    (silent = false) => {
      if (!silent) setLoading(true);
      apiFetch(
        `${apiBasePath}/${vm.id}/monitoring?range=${encodeURIComponent(range)}`,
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
    [apiBasePath, vm.id, range],
  );

  useEffect(() => {
    load(false);
  }, [load]);

  // Auto-refresh every 15s only while the VM is actively running
  useEffect(() => {
    if (vm.status !== "ACTIVE") return undefined;
    const timer = setInterval(() => load(true), 15000);
    return () => clearInterval(timer);
  }, [vm.status, load]);

  const series = data?.series || [];
  const latest = data?.latest || null;
  const isEmpty = series.length === 0;
  const isStoppedOrTerminated = vm.status !== "ACTIVE";

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-600" />
            Resource Monitoring
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {latest
              ? `Last sample: ${new Date(latest.sampledAt).toLocaleString()} (${data?.totalSamples ?? 0} points in range)`
              : "Samples are collected every 30s while the VM is running."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-1">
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
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {isStoppedOrTerminated && (
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center gap-2">
          <Info className="w-4 h-4 text-slate-500 shrink-0" />
          <span>
            This VM is currently <strong>{vm.status}</strong>. Live sampling is
            paused — switch to <strong>24h</strong>, <strong>7d</strong>, or{" "}
            <strong>All Time</strong> to inspect historical telemetry.
          </span>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[11px] font-medium">CPU Utilization</span>
            <Cpu className="w-3.5 h-3.5 text-indigo-600" />
          </div>
          <div className="text-lg font-bold text-slate-900">
            {latest ? `${latest.cpuNormalizedPct}%` : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {latest
              ? `Raw ${latest.cpuPercent}% across ${vm.vcpu} vCPU`
              : `${vm.vcpu} vCPU allocated`}
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[11px] font-medium">Memory Usage</span>
            <MemoryStick className="w-3.5 h-3.5 text-emerald-600" />
          </div>
          <div className="text-lg font-bold text-slate-900">
            {latest ? `${latest.memoryUsedMb} MB` : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {latest
              ? `${latest.memoryUsedPct}% of ${vm.memoryMb} MB`
              : `${vm.memoryMb} MB allocated`}
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[11px] font-medium">Network Rate</span>
            <Network className="w-3.5 h-3.5 text-sky-600" />
          </div>
          <div className="text-sm font-bold text-slate-900 pt-0.5">
            {latest
              ? `↓ ${latest.netRxKbps} · ↑ ${latest.netTxKbps} KB/s`
              : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {latest
              ? `Total: ${formatBytes(latest.netRxBytes)} RX / ${formatBytes(latest.netTxBytes)} TX`
              : "No network samples"}
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[11px] font-medium">
              Disk I/O &amp; Image
            </span>
            <HardDrive className="w-3.5 h-3.5 text-amber-600" />
          </div>
          <div className="text-sm font-bold text-slate-900 pt-0.5">
            {latest
              ? `R ${latest.diskRdKbps} · W ${latest.diskWrKbps} KB/s`
              : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {latest?.rootDiskUsedMb !== null &&
            latest?.rootDiskUsedMb !== undefined
              ? `qcow2 footprint: ${latest.rootDiskUsedMb} MB / ${vm.rootDiskGb} GB`
              : `${vm.rootDiskGb} GB root disk`}
          </div>
        </div>
      </div>

      {/* 2x2 Charts Grid */}
      {loading && !data ? (
        <div className="text-xs text-slate-500 py-8 text-center">
          Loading monitoring charts...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ChartCard
            title="CPU Utilization (%)"
            subtitle={`Normalized across ${vm.vcpu} vCPU`}
            empty={isEmpty}
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series}>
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
                  formatter={(v) => [`${v}%`, "CPU"]}
                  contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                />
                <Area
                  type="monotone"
                  dataKey="cpuNormalizedPct"
                  stroke="#4f46e5"
                  fill="#c7d2fe"
                  fillOpacity={0.45}
                  strokeWidth={2}
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </ChartCard>

          <ChartCard
            title="Memory Usage (MB)"
            subtitle={`Allocated limit: ${vm.memoryMb} MB`}
            empty={isEmpty}
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="sampledAt"
                  tickFormatter={(v) => formatAxisTime(v, range)}
                  tick={{ fontSize: 10, fill: "#64748b" }}
                  minTickGap={28}
                />
                <YAxis
                  domain={[0, vm.memoryMb]}
                  tick={{ fontSize: 10, fill: "#64748b" }}
                  width={42}
                />
                <Tooltip
                  labelFormatter={(v) => new Date(v).toLocaleString()}
                  formatter={(v) => [`${v} MB`, "RAM Used"]}
                  contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                />
                <Area
                  type="monotone"
                  dataKey="memoryUsedMb"
                  stroke="#059669"
                  fill="#a7f3d0"
                  fillOpacity={0.45}
                  strokeWidth={2}
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </ChartCard>

          <ChartCard
            title="Network Throughput (KB/s)"
            subtitle="Inbound (RX) and Outbound (TX)"
            empty={isEmpty}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="sampledAt"
                  tickFormatter={(v) => formatAxisTime(v, range)}
                  tick={{ fontSize: 10, fill: "#64748b" }}
                  minTickGap={28}
                />
                <YAxis tick={{ fontSize: 10, fill: "#64748b" }} width={42} />
                <Tooltip
                  labelFormatter={(v) => new Date(v).toLocaleString()}
                  formatter={(v, name) => [`${v} KB/s`, name]}
                  contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                <Line
                  type="monotone"
                  dataKey="netRxKbps"
                  name="RX (In)"
                  stroke="#0284c7"
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="netTxKbps"
                  name="TX (Out)"
                  stroke="#7c3aed"
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </ChartCard>

          <ChartCard
            title={
              diskMode === "throughput"
                ? "Disk I/O Throughput (KB/s)"
                : "Disk Operations (IOPS)"
            }
            subtitle="Read and Write activity on virtual disks"
            empty={isEmpty}
            rightSlot={
              <div className="inline-flex rounded-md bg-white border border-slate-200 p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  onClick={() => setDiskMode("throughput")}
                  className={`px-2 py-0.5 rounded ${
                    diskMode === "throughput"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600"
                  }`}
                >
                  KB/s
                </button>
                <button
                  type="button"
                  onClick={() => setDiskMode("iops")}
                  className={`px-2 py-0.5 rounded ${
                    diskMode === "iops"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600"
                  }`}
                >
                  IOPS
                </button>
              </div>
            }
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="sampledAt"
                  tickFormatter={(v) => formatAxisTime(v, range)}
                  tick={{ fontSize: 10, fill: "#64748b" }}
                  minTickGap={28}
                />
                <YAxis tick={{ fontSize: 10, fill: "#64748b" }} width={42} />
                <Tooltip
                  labelFormatter={(v) => new Date(v).toLocaleString()}
                  formatter={(v, name) => [
                    diskMode === "throughput" ? `${v} KB/s` : `${v} IOPS`,
                    name,
                  ]}
                  contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                <Line
                  type="monotone"
                  dataKey={
                    diskMode === "throughput" ? "diskRdKbps" : "diskRdIops"
                  }
                  name="Read"
                  stroke="#d97706"
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey={
                    diskMode === "throughput" ? "diskWrKbps" : "diskWrIops"
                  }
                  name="Write"
                  stroke="#e11d48"
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </ChartCard>
        </div>
      )}

      <div className="text-[11px] text-slate-500 flex items-center gap-1.5 pt-1 border-t border-slate-100">
        <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>
          Metrics are sourced from OpenNebula host-level KVM telemetry. In-guest
          filesystem usage requires enabling the QEMU Guest Agent inside the VM
          image.
        </span>
      </div>
    </div>
  );
}
