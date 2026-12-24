"use client";

import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * A QR code for the join link, drawn locally as inline SVG: no external image service,
 * so it works on a LAN without internet and the link never leaves the room.
 * Dark modules on white with a 4-module quiet zone, so phones can scan it from the couch.
 */
export function JoinQr({ url }: { url: string }) {
  const svg = useMemo(() => {
    if (!url) return "";
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  }, [url]);
  if (!svg) return null;
  return <div className="join-qr" role="img" aria-label={"Código QR para unirse: " + url} dangerouslySetInnerHTML={{ __html: svg }} />;
}
