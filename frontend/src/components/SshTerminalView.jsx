import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { apiFetch } from "../api/client.js";

function buildWsUrl(wsPath, ticket) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${wsPath}?ticket=${encodeURIComponent(ticket)}`;
}

export function SshTerminalView({ vmId, reconnectKey, onStatusChange }) {
  const containerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let hadError = false;
    let ws = null;
    let resizeObserver = null;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      fontFamily:
        "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: {
        background: "#0b1120",
        foreground: "#e2e8f0",
        cursor: "#818cf8",
        selectionBackground: "#312e81",
      },
      scrollback: 3000,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());

    if (containerRef.current) {
      term.open(containerRef.current);
      fitAddon.fit();
      term.focus();
    }

    const sendResize = () => {
      try {
        fitAddon.fit();
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            }),
          );
        }
      } catch {}
    };

    const dataDisposable = term.onData((data) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    onStatusChange?.("connecting", "");
    term.writeln(
      "\x1b[36mRequesting authenticated SSH console session...\x1b[0m",
    );

    apiFetch(`/api/vms/${vmId}/console-sessions`, {
      method: "POST",
      body: JSON.stringify({ protocol: "SSH" }),
    })
      .then((ticketRes) => {
        if (cancelled) return;
        const url = buildWsUrl(ticketRes.wsPath, ticketRes.ticket);
        ws = new WebSocket(url);

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          sendResize();
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "output") {
              term.write(msg.data);
            } else if (msg.type === "status" && msg.status === "connected") {
              onStatusChange?.("connected", "");
              term.clear();
              sendResize();
              term.focus();
            } else if (msg.type === "error") {
              hadError = true;
              onStatusChange?.("error", msg.message);
              term.writeln(`\r\n\x1b[31m${msg.message}\x1b[0m`);
            }
          } catch {}
        };

        ws.onerror = () => {
          if (!cancelled) {
            hadError = true;
            onStatusChange?.("error", "WebSocket connection failed.");
          }
        };

        ws.onclose = (ev) => {
          if (cancelled) return;
          const reason = ev.reason || "Connection closed";
          if (!hadError) {
            onStatusChange?.("disconnected", reason);
          }
          term.writeln(`\r\n\x1b[33m[Disconnected: ${reason}]\x1b[0m`);
        };
      })
      .catch((err) => {
        if (cancelled) return;
        onStatusChange?.("error", err.message);
        term.writeln(
          `\r\n\x1b[31mFailed to start SSH console: ${err.message}\x1b[0m`,
        );
      });

    if (containerRef.current && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => sendResize());
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      dataDisposable.dispose();
      try {
        if (ws && ws.readyState <= WebSocket.OPEN) {
          ws.close(1000, "Console unmounted");
        }
      } catch {}
      term.dispose();
    };
  }, [vmId, reconnectKey, onStatusChange]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full bg-[#0b1120] p-2 overflow-hidden"
    />
  );
}
