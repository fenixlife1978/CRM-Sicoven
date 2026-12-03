import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { ensureProductAnalyticsSchema, allowedAnalyticsOrigin, hashRequestIp, newAnalyticsEventId } from "@/lib/product-analytics";
import { bootstrapDatabase } from "@/lib/bootstrap";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";

const eventTypes = new Set(["page_view","download_click","whatsapp_click","lead_submit"]);
const desktopEventTypes = new Set(["app_launch","trial_started","trial_expired","license_activated","license_check","app_error"]);
const installTelemetryTypes = new Set(["install","first_launch"]);

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0,max);
  return result || null;
}

function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function json(request: NextRequest, body: unknown, status: number) {
  const origin = request.headers.get("origin");
  const response = NextResponse.json(body, { status });
  if (origin && allowedAnalyticsOrigin(origin)) {
    for (const [key, value] of Object.entries(corsHeaders(origin))) response.headers.set(key, value);
  }
  return response;
}

export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || !allowedAnalyticsOrigin(origin)) {
    return new NextResponse(null, { status: 403, headers: { "Vary": "Origin" } });
  }
  return new NextResponse(null, { status: 204, headers: corsHeaders(origin) });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && !allowedAnalyticsOrigin(origin)) {
    return json(request, { error: "Origen no autorizado." }, 403);
  }
  try {
    await bootstrapDatabase();
    await ensureProductAnalyticsSchema();
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(request, { error: "Solicitud inválida." }, 400);
    const data = body as Record<string, unknown>;
    const productCode = clean(data.product_code, 80)?.toUpperCase() || null;
    const eventType = clean(data.event_type, 32);
    const isDesktopEvent = !!eventType && desktopEventTypes.has(eventType);
    const isInstallTelemetry = !!eventType && installTelemetryTypes.has(eventType);
    if (!productCode || !eventType || (!eventTypes.has(eventType) && !isDesktopEvent && !isInstallTelemetry)) return json(request, { error: "Producto o evento inválido." }, 400);
    // Eventos sin Origin se admiten solo para telemetría desktop autorizada por producto.
    if (!origin && !((["SIFER360_LICORERIA","PLANILLA_ART177","NOTARIAVE_DESKTOP","SICOVEN_DESKTOP"].includes(productCode) && (isDesktopEvent || isInstallTelemetry)) ||
      (productCode === "CERTIFICACIONESVE_DESKTOP" && isInstallTelemetry))) {
      return json(request, { error: "Evento de escritorio no autorizado." }, 403);
    }
    if ((isDesktopEvent || isInstallTelemetry) && !["SIFER360_LICORERIA","PLANILLA_ART177","NOTARIAVE_DESKTOP","SICOVEN_DESKTOP","CERTIFICACIONESVE_DESKTOP"].includes(productCode)) {
      return json(request, { error: "La telemetría no corresponde a este producto." }, 403);
    }
    const db = getDb();
    const product = await db.execute({ sql: "SELECT id FROM products WHERE product_code=? AND status='active' LIMIT 1", args: [productCode] });
    if (!product.rows[0]) return json(request, { error: "Producto no registrado o inactivo." }, 404);

    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const ipHash = hashRequestIp(forwarded);
    const now = Math.floor(Date.now()/1000);
    const limit = await db.execute({ sql: "SELECT window_started_at,attempts FROM product_analytics_rate_limits WHERE ip_hash=? LIMIT 1", args: [ipHash] });
    const row = limit.rows[0];
    if (row && now - Number(row.window_started_at) < 3600 && Number(row.attempts) >= 120) {
      return json(request, { error: "Límite de eventos alcanzado." }, 429);
    }
    if (row && now - Number(row.window_started_at) < 3600) {
      await db.execute({ sql: "UPDATE product_analytics_rate_limits SET attempts=attempts+1 WHERE ip_hash=?", args: [ipHash] });
    } else {
      await db.execute({ sql: "INSERT INTO product_analytics_rate_limits(ip_hash,window_started_at,attempts) VALUES(?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET window_started_at=excluded.window_started_at,attempts=1", args: [ipHash,now] });
    }

    if (isInstallTelemetry) {
      const installationId = clean(data.installation_id, 128);
      if (!installationId || !/^[a-f0-9-]{32,128}$/i.test(installationId)) {
        return json(request, { error: "Identificador de instalación inválido." }, 400);
      }
      const telemetrySecret = process.env.SESSION_SECRET;
      if (!telemetrySecret || telemetrySecret.length < 32) return json(request, { error: "Telemetría no configurada." }, 503);
      const installationHash = createHash("sha256")
        .update(telemetrySecret)
        .update(":PRODUCT_INSTALL_TELEMETRY_V1:")
        .update(installationId)
        .digest("hex");
      const country = clean(request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry"), 8) || "";
      const region = clean(request.headers.get("x-vercel-ip-country-region") || request.headers.get("x-region"), 80) || "";
      const city = clean(request.headers.get("x-vercel-ip-city"), 80) || "";
      await db.execute({
        sql: "INSERT INTO product_install_telemetry_events(id,product_id,event_type,installation_hash,app_version,platform,country,region,city) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(product_id,event_type,installation_hash) DO NOTHING",
        args: [newAnalyticsEventId(),String(product.rows[0].id),eventType,installationHash,clean(data.app_version,30) || "",clean(data.platform,40) || "",country,region,city]
      });
    } else {
      const referrer = clean(data.referrer, 500);
      let referrerHost: string | null = null;
      if (referrer) { try { referrerHost = new URL(referrer).hostname.slice(0,160); } catch { referrerHost = null; } }
      await db.execute({
        sql: isDesktopEvent
          ? "INSERT INTO product_telemetry_events(id,product_id,event_type,session_id,source,medium,campaign,landing_path,referrer_host) VALUES(?,?,?,?,?,?,?,?,?)"
          : "INSERT INTO product_analytics_events(id,product_id,event_type,session_id,source,medium,campaign,landing_path,referrer_host,country,region,city) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        args: [newAnalyticsEventId(),String(product.rows[0].id),eventType,clean(data.session_id,80),clean(data.source,100),clean(data.medium,100),clean(data.campaign,120),clean(data.landing_path,300),referrerHost,
          clean(request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry"),8) || "",
          clean(request.headers.get("x-vercel-ip-country-region") || request.headers.get("x-region"),80) || "",
          clean(request.headers.get("x-vercel-ip-city"),80) || ""]
      });
    }
    return json(request, { ok: true }, 202);
  } catch {
    return json(request, { error: "No se pudo registrar el evento." }, 503);
  }
}
