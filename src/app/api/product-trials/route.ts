import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { bootstrapDatabase } from "@/lib/bootstrap";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

function issueTrialToken(payload: Record<string, unknown>) {
  const pem = process.env.CERTIFICACIONESVE_LICENSE_SIGNING_PRIVATE_KEY
    || (process.env.CERTIFICACIONESVE_LICENSE_SIGNING_PRIVATE_KEY_B64
      ? Buffer.from(process.env.CERTIFICACIONESVE_LICENSE_SIGNING_PRIVATE_KEY_B64, "base64").toString("utf8")
      : undefined);
  if (!pem) throw new Error("Falta CERTIFICACIONESVE_LICENSE_SIGNING_PRIVATE_KEY.");
  const bytes = Buffer.from(JSON.stringify(payload));
  const signature = sign(null, bytes, createPrivateKey(pem));
  return bytes.toString("base64url") + "." + signature.toString("base64url");
}

/** Inicia una prueba de 48 horas o recupera un período extendido autorizado por CRM. */
export async function POST(request: NextRequest) {
  try {
    await bootstrapDatabase();
    const body: unknown = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Solicitud inválida." }, { status: 400, headers: NO_STORE });
    }
    const data = body as Record<string, unknown>;
    const productCode = typeof data.productCode === "string" ? data.productCode.trim().toUpperCase() : "";
    const installationId = typeof data.installationId === "string" ? data.installationId.trim() : "";
    const refresh = data.refresh === true;
    if (productCode !== "CERTIFICACIONESVE_DESKTOP" || !/^[A-Za-z0-9_-]{20,160}$/.test(installationId)) {
      return NextResponse.json({ error: "Identificador de producto o instalación inválido." }, { status: 400, headers: NO_STORE });
    }

    const db = getDb();
    await db.execute(`CREATE TABLE IF NOT EXISTS product_trials (
      id TEXT PRIMARY KEY,
      product_code TEXT NOT NULL,
      installation_hash TEXT NOT NULL,
      started_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired')),
      UNIQUE(product_code, installation_hash)
    )`);
    const installationHash = createHash("sha256")
      .update("CERTIFICACIONESVE_TRIAL_V1:")
      .update(installationId)
      .digest("hex");
    const existing = await db.execute({
      sql: "SELECT id,started_at,expires_at,status FROM product_trials WHERE product_code=? AND installation_hash=? LIMIT 1",
      args: [productCode, installationHash]
    });
    if (existing.rows.length) {
      const row = existing.rows[0];
      const expiry = Date.parse(String(row.expires_at));
      // Refresh is read-only: only a previously registered trial with a future
      // expiration can be reissued. The client cannot supply or alter expiry.
      if (refresh) {
        if (String(row.status) !== "active" || !Number.isFinite(expiry) || expiry <= Date.now()) {
          return NextResponse.json({ error: "No existe una extensión de prueba vigente autorizada por el administrador." }, { status: 409, headers: NO_STORE });
        }
        const token = issueTrialToken({
          v: 1, type: "trial", trialId: String(row.id), productCode,
          installationHash, startedAt: String(row.started_at), expiresAt: String(row.expires_at)
        });
        return NextResponse.json({ ok: true, token, startedAt: row.started_at, expiresAt: row.expires_at, refreshed: true }, { headers: NO_STORE });
      }
      if (String(row.status) !== "active" || expiry <= Date.now()) {
        await db.execute({ sql: "UPDATE product_trials SET status='expired' WHERE id=?", args: [String(row.id)] });
        return NextResponse.json({ error: "La prueba gratuita de este equipo ya fue utilizada o venció. Activa tu licencia vitalicia para continuar." }, { status: 409, headers: NO_STORE });
      }
      const token = issueTrialToken({
        v: 1, type: "trial", trialId: String(row.id), productCode,
        installationHash, startedAt: String(row.started_at), expiresAt: String(row.expires_at)
      });
      return NextResponse.json({ ok: true, token, startedAt: row.started_at, expiresAt: row.expires_at, remainingTrial: true }, { headers: NO_STORE });
    }

    // Never create a new trial from a refresh request: extensions require an
    // existing installation record and an explicit CRM-admin extension.
    if (refresh) return NextResponse.json({ error: "No existe un registro de prueba para esta instalación." }, { status: 404, headers: NO_STORE });

    const product = await db.execute({
      sql: "SELECT id FROM products WHERE product_code=? AND status='active' LIMIT 1",
      args: [productCode]
    });
    if (!product.rows.length) return NextResponse.json({ error: "Producto no disponible para prueba." }, { status: 404, headers: NO_STORE });

    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + 48 * 60 * 60 * 1000);
    const id = randomUUID();
    await db.execute({
      sql: "INSERT INTO product_trials (id,product_code,installation_hash,started_at,expires_at,status) VALUES (?,?,?,?,?,'active')",
      args: [id, productCode, installationHash, startedAt.toISOString(), expiresAt.toISOString()]
    });
    const token = issueTrialToken({
      v: 1, type: "trial", trialId: id, productCode, installationHash,
      startedAt: startedAt.toISOString(), expiresAt: expiresAt.toISOString()
    });
    return NextResponse.json({
      ok: true, token, startedAt: startedAt.toISOString(),
      expiresAt: expiresAt.toISOString(), durationHours: 48
    }, { status: 201, headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "No fue posible iniciar la prueba. Verifica la conexión y vuelve a intentarlo." }, { status: 503, headers: NO_STORE });
  }
}
