import { useEffect, useRef } from "react";
import RFB from "@novnc/novnc";
import { apiFetch } from "../api/client.js";

function buildWsUrl(wsPath, ticket) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${wsPath}?ticket=${encodeURIComponent(ticket)}`;
}

export function VncDisplayView({
  vmId,
  reconnectKey,
  rfbControlRef,
  onStatusChange,
}) {
  const screenRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let rfb = null;

    onStatusChange?.("connecting", "");

    apiFetch(`/api/vms/${vmId}/console-sessions`, {
      method: "POST",
      body: JSON.stringify({ protocol: "VNC" }),
    })
      .then((ticketRes) => {
        if (cancelled || !screenRef.current) return;
        const url = buildWsUrl(ticketRes.wsPath, ticketRes.ticket);

        rfb = new RFB(screenRef.current, url);
        rfb.scaleViewport = true;
        rfb.resizeSession = false;
        rfb.background = "#0b1120";
        rfb.focusOnClick = true;

        if (rfbControlRef) {
          rfbControlRef.current = rfb;
        }

        rfb.addEventListener("connect", () => {
          if (!cancelled) {
            onStatusChange?.("connected", "");
            rfb.focus();
          }
        });

        rfb.addEventListener("disconnect", (ev) => {
          if (cancelled) return;
          const clean = ev?.detail?.clean;
          onStatusChange?.(
            clean ? "disconnected" : "error",
            clean
              ? "VNC session disconnected."
              : "VNC connection interrupted unexpectedly.",
          );
        });

        rfb.addEventListener("securityfailure", (ev) => {
          if (!cancelled) {
            onStatusChange?.(
              "error",
              ev?.detail?.reason || "VNC authentication failed.",
            );
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          onStatusChange?.("error", err.message);
        }
      });

    return () => {
      cancelled = true;
      if (rfbControlRef) {
        rfbControlRef.current = null;
      }
      try {
        rfb?.disconnect();
      } catch {}
    };
  }, [vmId, reconnectKey, rfbControlRef, onStatusChange]);

  return (
    <div
      ref={screenRef}
      className="w-full h-full bg-[#0b1120] flex items-center justify-center overflow-hidden"
    />
  );
}
