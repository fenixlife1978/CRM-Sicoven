import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { ensureSchema, getDb } from "@/lib/db";

let bootstrapPromise: Promise<void> | undefined;

export async function bootstrapDatabase() {
  if (!bootstrapPromise) bootstrapPromise = runBootstrap().catch((error) => { bootstrapPromise = undefined; throw error; });
  return bootstrapPromise;
}
async function runBootstrap() {
  await ensureSchema();
  const db = getDb();

  // Canonical Planilla Art.177 product identity and lifetime single-device offer.
  // Idempotent: locate existing product by code, stable id, or normalized name.
  const planillaCode = "PLANILLA_ART177";
  const planillaLookup = await db.execute({
    sql: "SELECT id FROM products WHERE product_code=? OR id=? OR LOWER(TRIM(name))=LOWER(?) ORDER BY CASE WHEN product_code=? THEN 0 WHEN id=? THEN 1 ELSE 2 END,created_at,id LIMIT 1",
    args: [planillaCode, "prod-planilla-art177", "Planilla Art.177", planillaCode, "prod-planilla-art177"]
  });
  let planillaProductId = planillaLookup.rows[0]?.id ? String(planillaLookup.rows[0].id) : "";
  if (!planillaProductId) {
    planillaProductId = "prod-planilla-art177";
    await db.execute({
      sql: "INSERT INTO products (id,name,product_code,edition,version,description,slogan,download_url,download_label,status) VALUES (?,?,?,?,?,?,?,?,?,'active')",
      args: [planillaProductId, "Planilla Art.177", planillaCode, "Vitalicia · 1 equipo", "1.0.6", "Control local de entradas y salidas de inventario conforme al Artículo 177 del Reglamento de la Ley de ISLR.", "Control de inventario y planilla oficial en tu equipo.", "https://github.com/tauro110710/Planilla/releases/download/V1.0.6/Planilla-Art177-Setup-v1.0.6.exe", "Windows · v1.0.6 · Instalador"]
    });
  } else {
    await db.execute({
      sql: "UPDATE products SET name=?,product_code=?,edition=?,version=?,download_url=?,download_label=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: ["Planilla Art.177", planillaCode, "Vitalicia · 1 equipo", "1.0.6", "https://github.com/tauro110710/Planilla/releases/download/V1.0.6/Planilla-Art177-Setup-v1.0.6.exe", "Windows · v1.0.6 · Instalador", planillaProductId]
    });
  }

  // Existing plans may be inactive or have outdated terms. Always repair the
  // canonical single-device lifetime offer instead of counting inactive rows.
  const planLookup = await db.execute({
    sql: "SELECT id FROM commercial_plans WHERE product_id=? ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END LIMIT 1",
    args: [planillaProductId, "plan-planilla-art177-vitalicio"]
  });
  const planillaPlanId = planLookup.rows[0]?.id ? String(planLookup.rows[0].id) : "plan-planilla-art177-vitalicio";
  if (planillaPlanId === "plan-planilla-art177-vitalicio" && !planLookup.rows[0]) {
    await db.execute({
      sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,'USD',NULL,1,1)",
      args: [planillaPlanId, planillaProductId, "Vitalicio · 1 equipo", "Licencia vitalicia para un solo equipo. Sin vencimiento.", 40]
    });
  } else {
    await db.execute({
      sql: "UPDATE commercial_plans SET product_id=?,name=?,description=?,price_amount=40,currency='USD',duration_days=NULL,max_activations=1,active=1 WHERE id=?",
      args: [planillaProductId, "Vitalicio · 1 equipo", "Licencia vitalicia para un solo equipo. Sin vencimiento.", planillaPlanId]
    });
  }
  await db.execute({
    sql: "UPDATE commercial_plans SET active=0 WHERE product_id=? AND id<>?",
    args: [planillaProductId, planillaPlanId]
  });

  // Vincular el producto CertificacionesVE ya creado en el CRM con su Release oficial.
  // La búsqueda es idempotente y conserva su descripción, slogan, imágenes, planes y licencias.
  const certificacionesProduct = await db.execute({
    sql: "SELECT id FROM products WHERE product_code='CERTIFICACIONESVE_DESKTOP' OR LOWER(REPLACE(REPLACE(REPLACE(TRIM(name),' ',''),'-',''),'_',''))='certificacionesve' ORDER BY CASE WHEN product_code='CERTIFICACIONESVE_DESKTOP' THEN 0 ELSE 1 END,created_at,id LIMIT 1"
  });
  if (certificacionesProduct.rows.length) {
    const productId = String(certificacionesProduct.rows[0].id);
    await db.execute({
      sql: "UPDATE products SET product_code='CERTIFICACIONESVE_DESKTOP',version=CASE WHEN product_code='CERTIFICACIONESVE_DESKTOP' THEN version ELSE '1.0.0' END,download_url=CASE WHEN product_code='CERTIFICACIONESVE_DESKTOP' THEN download_url ELSE 'https://github.com/tauro110710/CertificacionesVE/releases/download/v1.0.0/CertificacionesVE-Setup-1.0.0.exe' END,download_label=CASE WHEN product_code='CERTIFICACIONESVE_DESKTOP' THEN download_label ELSE 'Descarga gratuita · Instalador Windows · v1.0.0' END,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [productId]
    });
    const planLookup = await db.execute({
      sql: "SELECT id FROM commercial_plans WHERE product_id=? ORDER BY CASE WHEN id='plan-certificacionesve-vitalicio' THEN 0 ELSE 1 END,created_at,id LIMIT 1",
      args: [productId]
    });
    const planId = planLookup.rows[0]?.id ? String(planLookup.rows[0].id) : "plan-certificacionesve-vitalicio";
    if (planLookup.rows.length) {
      await db.execute({
        sql: "UPDATE commercial_plans SET name='Vitalicio · 1 equipo',description='Licencia vitalicia para un solo equipo. Pago único de USD 50. Sin renovaciones ni pagos recurrentes.',price_amount=50,currency='USD',duration_days=NULL,max_activations=1,active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        args: [planId]
      });
    } else {
      await db.execute({
        sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,? ,?,50,'USD',NULL,1,1)",
        args: [planId,productId,'Vitalicio · 1 equipo','Licencia vitalicia para un solo equipo. Pago único de USD 50. Sin renovaciones ni pagos recurrentes.']
      });
    }
    await db.execute({
      sql: "UPDATE commercial_plans SET active=0,updated_at=CURRENT_TIMESTAMP WHERE product_id=? AND id<>?",
      args: [productId,planId]
    });
    await db.execute({
      sql: "UPDATE products SET edition='Vitalicio · 1 equipo',download_label='Instalador Windows · v1.0.0',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [productId]
    });
  }

  const email = process.env.CRM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.CRM_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 12) throw new Error("CRM_ADMIN_PASSWORD debe tener al menos 12 caracteres.");
  const existing = await db.execute({ sql: "SELECT id FROM crm_users WHERE email = ? LIMIT 1", args: [email] });
  if (existing.rows.length) return;
  const passwordHash = await bcrypt.hash(password, 12);
  await db.execute({ sql: "INSERT INTO crm_users (id,email,password_hash,role,active) VALUES (?,?,?,'admin',1)", args: [randomUUID(), email, passwordHash] });
}
