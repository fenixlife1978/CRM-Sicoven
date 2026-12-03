import { NextRequest, NextResponse } from "next/server";
import { bootstrapDatabase } from "@/lib/bootstrap";
import { ensureProductAnalyticsSchema, hashRequestIp, newAnalyticsEventId } from "@/lib/product-analytics";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function clean(value: string | null, max: number) {
  return (value || "").trim().replace(/[\\u0000-\\u001f\\u007f]/g, "").slice(0, max);
}

export async function GET(request: NextRequest) {
  const productCode = clean(request.nextUrl.searchParams.get("productCode"), 80).toUpperCase();
  if (!productCode) return NextResponse.json({ error: "Código de producto requerido." }, { status: 400 });

  try {
    await bootstrapDatabase();
    await ensureProductAnalyticsSchema();
    const db = getDb();
    const result = await db.execute({
      sql: "SELECT id,download_url FROM products WHERE product_code=? AND status='active' AND download_url IS NOT NULL AND download_url<>'' ORDER BY updated_at DESC LIMIT 1",
      args: [productCode]
    });
    const row = result.rows[0];
    // Fallback from the public product card; only GitHub release EXE URLs are accepted.
    const fallbackUrl = clean(request.nextUrl.searchParams.get("fallback"), 2000);
    const downloadUrl = row?.download_url ? String(row.download_url) : fallbackUrl;
    if (!downloadUrl) return NextResponse.json({ error: "Instalador no disponible para este producto." }, { status: 404 });
    let target: URL;
    try {
      target = new URL(downloadUrl);
      if (target.protocol !== "https:" || target.hostname !== "github.com" || !target.pathname.includes("/releases/download/") || !target.pathname.toLowerCase().endsWith(".exe")) throw new Error("URL no permitida");
    } catch {
      return NextResponse.json({ error: "URL del instalador inválida o no oficial." }, { status: 503 });
    }

    // Count the user-initiated download from the CRM catalog and store only coarse
    // hosting-derived geo fields. Never persist the raw IP in analytics records.
    try {
      const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      const ipHash = hashRequestIp(forwarded);
      const now = Math.floor(Date.now() / 1000);
      const limit = await db.execute({
        sql: "SELECT window_started_at,attempts FROM product_analytics_rate_limits WHERE ip_hash=? LIMIT 1",
        args: [ipHash]
      });
      const rowLimit = limit.rows[0];
      if (!rowLimit || now - Number(rowLimit.window_started_at) >= 3600 || Number(rowLimit.attempts) < 120) {
        if (rowLimit && now - Number(rowLimit.window_started_at) < 3600) {
          await db.execute({ sql: "UPDATE product_analytics_rate_limits SET attempts=attempts+1 WHERE ip_hash=?", args: [ipHash] });
        } else {
          await db.execute({
            sql: "INSERT INTO product_analytics_rate_limits(ip_hash,window_started_at,attempts) VALUES(?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET window_started_at=excluded.window_started_at,attempts=1",
            args: [ipHash, now]
          });
        }
        let referrerHost: string | null = null;
        const referrer = request.headers.get("referer");
        if (referrer) { try { referrerHost = new URL(referrer).hostname.slice(0,160); } catch { referrerHost = null; } }
        await db.execute({
          sql: "INSERT INTO product_analytics_events(id,product_id,event_type,source,medium,landing_path,referrer_host,country,region,city) VALUES(?,?,?,?,?,?,?,?,?,?)",
          args: [
            newAnalyticsEventId(), String(row.id), "download_click", "crm-catalog", "web", "/",
            referrerHost,
            clean(request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry"), 8),
            clean(request.headers.get("x-vercel-ip-country-region") || request.headers.get("x-region"), 80),
            clean(request.headers.get("x-vercel-ip-city"), 80)
          ]
        });
      }
    } catch {
      // Analytics failures must never prevent the user from downloading the installer.
    }
    return NextResponse.redirect(target, 302);
  } catch {
    return NextResponse.json({ error: "No se pudo resolver el instalador del catálogo." }, { status: 503 });
  }
}
