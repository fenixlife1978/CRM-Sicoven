import { NextRequest, NextResponse } from "next/server";
import { bootstrapDatabase } from "@/lib/bootstrap";
import { ensureProductAnalyticsSchema, hashRequestIp, newAnalyticsEventId } from "@/lib/product-analytics";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function clean(value: string | null, max: number) {
  return (value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

// Planilla Art.177 uses a pinned, verified official release to prevent stale CRM URLs.
const PLANILLA_ART177_INSTALLER = "https://github.com/tauro110710/Planilla/releases/download/V1.0.16/Planilla-Art177-Setup-v1.0.16.exe";

function currentOfficialInstaller(productCode: string, catalogUrl: URL | null, fallback: URL | null): URL | null {
  const normalized = productCode.toUpperCase();
  if (normalized.includes("PLANILLA") || normalized.includes("ART177") || normalized.includes("ART.177")) {
    return new URL(PLANILLA_ART177_INSTALLER);
  }
  return catalogUrl || fallback;
}

function officialInstaller(value: string | null): URL | null {
  const raw = clean(value, 2000);
  if (!raw) return null;
  try {
    const target = new URL(raw);
    if (
      target.protocol !== "https:" ||
      target.hostname !== "github.com" ||
      target.username || target.password ||
      !target.pathname.includes("/releases/download/") ||
      !target.pathname.toLowerCase().endsWith(".exe")
    ) return null;
    return target;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const productCode = clean(request.nextUrl.searchParams.get("productCode"), 80).toUpperCase();
  if (!productCode) return NextResponse.json({ error: "Código de producto requerido." }, { status: 400 });

  // The catalog card carries an official-release fallback so downloads do not
  // depend on Turso being reachable at click time.
  const fallback = officialInstaller(request.nextUrl.searchParams.get("fallback"));
  let downloadUrl: URL | null = fallback;
  let productId: string | null = null;
  let db: ReturnType<typeof getDb> | null = null;

  try {
    await bootstrapDatabase();
    await ensureProductAnalyticsSchema();
    db = getDb();
    const result = await db.execute({
      sql: "SELECT id,download_url FROM products WHERE product_code=? AND status='active' AND download_url IS NOT NULL AND download_url<>'' ORDER BY updated_at DESC LIMIT 1",
      args: [productCode]
    });
    const row = result.rows[0];
    if (row?.id) productId = String(row.id);
    const catalogUrl = officialInstaller(row?.download_url ? String(row.download_url) : null);
    downloadUrl = currentOfficialInstaller(productCode, catalogUrl, fallback);
  } catch {
    // Database/bootstrap outage must not make the public catalog installer unusable.
  }

  if (!downloadUrl) {
    return NextResponse.json({ error: "Instalador oficial no disponible o URL inválida. Revisa la ficha del producto." }, { status: 503 });
  }

  // Analytics are best-effort and only attached to an existing catalog product.
  if (db && productId) {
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
            newAnalyticsEventId(), productId, "download_click", "crm-catalog", "web", "/",
            referrerHost,
            clean(request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry"), 8),
            clean(request.headers.get("x-vercel-ip-country-region") || request.headers.get("x-region"), 80),
            clean(request.headers.get("x-vercel-ip-city"), 80)
          ]
        });
      }
    } catch {
      // Analytics failures must never prevent the installer redirect.
    }
  }

  return NextResponse.redirect(downloadUrl, 302);
}
