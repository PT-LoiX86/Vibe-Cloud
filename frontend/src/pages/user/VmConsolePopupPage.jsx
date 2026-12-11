import { useEffect, useState, useRef, useCallback } from "react";
import {
  Terminal,
  Monitor,
  RefreshCw,
  Maximize2,
  Minimize2,
  X,
  Command,
} from "lucide-react";
import { apiFetch } from "../../api/client.js";
import { SshTerminalView } from "../../components/SshTerminalView.jsx";
import { VncDisplayView } from "../../components/VncDisplayView.jsx";

const STATUS_BADGE = {
  connecting: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  connected: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  disconnected: "bg-slate-600/30 text-slate-300 border-slate-500/40",
  error: "bg-rose-500/20 text-rose-300 border-rose-500/40",
};

export function VmConsolePopupPage({ vmId }) {
  const [vm, setVm] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [protocol, setProtocol] = useState("SSH"); // 'SSH' | 'VNC'
  const [reconnectKey, setReconnectKey] = useState(0);
  const [connStatus, setConnStatus] = useState("connecting");
  const [connDetail, setConnDetail] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);

  const rootRef = useRef(null);
  const rfbControlRef = useRef(null);

  useEffect(() => {
    apiFetch("/api/vms?includeTerminated=true")
      .then((data) => {
        const match = (data.virtualMachines || []).find((v) => v.id === vmId);
        if (!match) {
          setLoadError("Virtual machine not found or access denied.");
          return;
        }
        setVm(match);
        document.title = `Console — ${match.name} | Vibe-Cloud`;
      })
      .catch((err) => setLoadError(err.message));
  }, [vmId]);

  useEffect(() => {
    const onFsChange = () =>
      setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const handleStatusChange = useCallback((status, detail = "") => {
    setConnStatus(status);
    setConnDetail(detail);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {}
  };

  if (loadError) {
    return (
      <div className="h-screen w-screen bg-slate-950 text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-3 text-center">
          <p className="text-sm text-rose-400 font-semibold">{loadError}</p>
          <button
            type="button"
            onClick={() => window.close()}
            className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
          >
            Close Window
          </button>
        </div>
      </div>
    );
  }

  if (!vm) {
    return (
      <div className="h-screen w-screen bg-slate-950 text-slate-400 flex items-center justify-center text-sm">
        Loading console session...
      </div>
    );
  }

  const isRunning = vm.status === "ACTIVE";

  return (
    <div
      ref={rootRef}
      className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 select-none"
    >
      {/* Console Top Toolbar */}
      <header className="h-12 px-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-bold text-sm text-white truncate">
            {vm.name}
          </span>
          <span className="text-[11px] font-mono text-slate-400 hidden sm:inline">
            ONE #{vm.opennebulaVmId}
            {vm.ipAddress ? ` • ${vm.ipAddress}` : ""}
          </span>
          <span
            className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full border ${STATUS_BADGE[connStatus] || STATUS_BADGE.disconnected}`}
          >
            {connStatus}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Protocol Switcher */}
          <div className="inline-flex rounded-lg bg-slate-800 p-0.5 border border-slate-700">
            <button
              type="button"
              onClick={() => {
                setProtocol("SSH");
                setReconnectKey((k) => k + 1);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                protocol === "SSH"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
              SSH Terminal
            </button>
            <button
              type="button"
              onClick={() => {
                setProtocol("VNC");
                setReconnectKey((k) => k + 1);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                protocol === "VNC"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              VNC Display
            </button>
          </div>

          {protocol === "VNC" && connStatus === "connected" && (
            <button
              type="button"
              onClick={() => rfbControlRef.current?.sendCtrlAltDel()}
              title="Send Ctrl+Alt+Del"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1"
            >
              <Command className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Ctrl+Alt+Del</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setReconnectKey((k) => k + 1)}
            title="Reconnect"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reconnect</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => window.close()}
            title="Close Console Window"
            className="p-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 text-rose-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Optional Error Banner */}
      {connDetail && connStatus === "error" && (
        <div className="px-4 py-2 bg-rose-950/80 border-b border-rose-800/60 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{connDetail}</span>
          {protocol === "SSH" && (
            <button
              type="button"
              onClick={() => {
                setProtocol("VNC");
                setReconnectKey((k) => k + 1);
              }}
              className="px-2.5 py-1 rounded bg-rose-800 hover:bg-rose-700 text-white font-semibold shrink-0"
            >
              Switch to VNC Display
            </button>
          )}
        </div>
      )}

      {/* Main Console Viewport */}
      <main className="flex-1 min-h-0 relative">
        {!isRunning ? (
          <div className="h-full flex items-center justify-center p-6 text-center">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-slate-200">
                VM is currently {vm.status}
              </p>
              <p className="text-xs text-slate-400">
                Start this virtual machine from My VMs before opening the
                console.
              </p>
            </div>
          </div>
        ) : protocol === "SSH" ? (
          <SshTerminalView
            vmId={vm.id}
            reconnectKey={reconnectKey}
            onStatusChange={handleStatusChange}
          />
        ) : (
          <VncDisplayView
            vmId={vm.id}
            reconnectKey={reconnectKey}
            rfbControlRef={rfbControlRef}
            onStatusChange={handleStatusChange}
          />
        )}
      </main>
    </div>
  );
}
