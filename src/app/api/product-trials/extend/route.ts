import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { bootstrapDatabase } from "@/lib/bootstrap";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/** Extensión de cortesía de prueba: solo un administrador autenticado puede conceder días. */
/** Lista pruebas para que el administrador pueda gestionar extensiones desde el CRM. */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "No autenticado." }, { status: 401, headers: NO_STORE });
  if (session.role !== "admin") return NextResponse.json({ error: "Solo el administrador puede consultar pruebas." }, { status: 403, headers: NO_STORE });
  try {
    await bootstrapDatabase();
    const result = await getDb().execute("SELECT id,product_code,installation_hash,started_at,expires_at,status FROM product_trials ORDER BY expires_at DESC");
    return NextResponse.json({ trials: result.rows }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "No se pudieron consultar las pruebas." }, { status: 503, headers: NO_STORE });
  }
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "No autenticado." }, { status: 401, headers: NO_STORE });
  if (session.role !== "admin") return NextResponse.json({ error: "Solo el administrador puede extender pruebas." }, { status: 403, headers: NO_STORE });

  try {
    await bootstrapDatabase();
    const body: unknown = await request.json();
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Solicitud inválida." }, { status: 400, headers: NO_STORE });
    const data = body as Record<string, unknown>;
    const trialId = typeof data.trialId === "string" ? data.trialId.trim() : "";
    const extraDays = Number(data.extraDays);
    if (!trialId || !Number.isInteger(extraDays) || extraDays < 1 || extraDays > 365) {
      return NextResponse.json({ error: "Indica una prueba válida y entre 1 y 365 días adicionales." }, { status: 400, headers: NO_STORE });
    }

    const db = getDb();
    const found = await db.execute({
      sql: "SELECT id,product_code,installation_hash,started_at,expires_at,status FROM product_trials WHERE id=? LIMIT 1",
      args: [trialId]
    });
    if (!found.rows.length) return NextResponse.json({ error: "No se encontró la prueba solicitada." }, { status: 404, headers: NO_STORE });
    const row = found.rows[0];
    const currentExpiry = Date.parse(String(row.expires_at));
    if (!Number.isFinite(currentExpiry)) return NextResponse.json({ error: "El registro tiene una fecha de expiración inválida." }, { status: 409, headers: NO_STORE });
    const from = Math.max(currentExpiry, Date.now());
    const expiresAt = new Date(from + extraDays * 86400000).toISOString();
    await db.batch([
      {
        sql: "UPDATE product_trials SET expires_at=?,status='active' WHERE id=?",
        args: [expiresAt, trialId]
      },
      {
        sql: "INSERT INTO audit_log (id,user_id,action,entity_type,entity_id,metadata_json) VALUES (?,?,?,?,?,?)",
        args: [randomUUID(), session.sub, "product_trial_extended", "product_trial", trialId, JSON.stringify({ productCode: String(row.product_code), extraDays, previousExpiresAt: String(row.expires_at), expiresAt, installationHash: String(row.installation_hash) })]
      }
    ], "write");
    return NextResponse.json({ ok: true, trialId, extraDays, previousExpiresAt: String(row.expires_at), expiresAt }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "No se pudo extender la prueba. Intenta nuevamente." }, { status: 503, headers: NO_STORE });
  }
}
