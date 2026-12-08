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
  // Trial registry must exist before the admin panel lists installations,
  // even when no client has started a trial yet.
  await db.execute(`CREATE TABLE IF NOT EXISTS product_trials (
    id TEXT PRIMARY KEY,
    product_code TEXT NOT NULL,
    installation_hash TEXT NOT NULL,
    started_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired')),
    UNIQUE(product_code, installation_hash)
  )`);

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
      args: [planillaProductId, "Planilla Art.177", planillaCode, "Vitalicia · 1 equipo", "1.0.7", "Control local de entradas y salidas de inventario conforme al Artículo 177 del Reglamento de la Ley de ISLR.", "Control de inventario y planilla oficial en tu equipo.", "https://github.com/tauro110710/Planilla/releases/download/V1.0.7/Planilla-Art177-Setup-v1.0.7.exe", "Windows · v1.0.7 · Instalador"]
    });
  } else {
    await db.execute({
      sql: "UPDATE products SET name=?,product_code=?,edition=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: ["Planilla Art.177", planillaCode, "Vitalicia · 1 equipo", planillaProductId]
    });
  }
  // GitHub Release oficial: no fijar versión ni degradar la ficha cuando el API falle.
  try {
    const response = await fetch("https://api.github.com/repos/tauro110710/Planilla/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find((a) => /Planilla-Art177-Setup-v[0-9.]+\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `Windows · v${version} · Instalador`, planillaProductId] });
      }
    }
  } catch { /* Mantener la última versión sincronizada si GitHub no responde. */ }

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

  // SICOVEN: crear/reparar su ficha de catálogo y sincronizar siempre el asset
  // del Release oficial. Esto evita el 404 del botón amarillo cuando falta
  // download_url en el registro de Turso o quedó apuntando a una versión vieja.
  const sicovenCode = "SICOVEN_DESKTOP";
  const sicovenLookup = await db.execute({
    sql: "SELECT id FROM products WHERE product_code=? OR LOWER(TRIM(name)) LIKE 'sicoven%' ORDER BY CASE WHEN product_code=? THEN 0 ELSE 1 END,created_at,id LIMIT 1",
    args: [sicovenCode, sicovenCode]
  });
  let sicovenProductId = sicovenLookup.rows[0]?.id ? String(sicovenLookup.rows[0].id) : "prod-sicoven-desktop";
  if (!sicovenLookup.rows[0]) {
    await db.execute({
      sql: "INSERT OR IGNORE INTO products (id,name,product_code,edition,version,description,download_url,download_label,status) VALUES (?,?,?,?,?,?,?,?, 'active')",
      args: [sicovenProductId, "SICOVEN", sicovenCode, "Aplicación de escritorio Windows", "1.1.12", "Sistema de control de ventas, inventario y operaciones comerciales.", "https://github.com/tauro110710/Sicoven/releases/download/v1.1.12/SICOVEN-Setup-1.1.12-x64.exe", "Windows · v1.1.12 · Instalador"]
    });
    const verifySicoven = await db.execute({ sql: "SELECT id FROM products WHERE product_code=? LIMIT 1", args: [sicovenCode] });
    sicovenProductId = verifySicoven.rows[0]?.id ? String(verifySicoven.rows[0].id) : sicovenProductId;
  } else {
    await db.execute({
      sql: "UPDATE products SET name='SICOVEN',product_code=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [sicovenCode, sicovenProductId]
    });
  }
  try {
    const response = await fetch("https://api.github.com/repos/tauro110710/Sicoven/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find((a) => /SICOVEN-Setup-[0-9.]+-x64\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `Windows · v${version} · Instalador`, sicovenProductId] });
      }
    }
  } catch { /* Conservar el asset conocido; reintentar al iniciar otra instancia. */ }

  // Registrar CertificacionesVE en el catálogo central aunque aún no existiera.
  // La identidad de producto habilita la recepción de eventos desde su desktop.
  // Se conserva la ficha, versión, URL, imágenes y planes preexistentes.
  const certificacionesProduct = await db.execute({
    sql: "SELECT id FROM products WHERE product_code='CERTIFICACIONESVE_DESKTOP' OR LOWER(REPLACE(REPLACE(REPLACE(TRIM(name),' ',''),'-',''),'_',''))='certificacionesve' ORDER BY CASE WHEN product_code='CERTIFICACIONESVE_DESKTOP' THEN 0 ELSE 1 END,created_at,id LIMIT 1"
  });
  let certificacionesProductId = certificacionesProduct.rows[0]?.id ? String(certificacionesProduct.rows[0].id) : "";
  if (!certificacionesProductId) {
    certificacionesProductId = "prod-certificacionesve-desktop";
    await db.execute({
      sql: "INSERT OR IGNORE INTO products (id,name,product_code,edition,version,description,status) VALUES (?,?,?,?,?,?, 'active')",
      args: [certificacionesProductId, "Certificaciones VE", "CERTIFICACIONESVE_DESKTOP", "Aplicación de escritorio Windows", "1.1.7", "Sistema local para emisión y gestión de certificaciones profesionales. La telemetría registra únicamente eventos mínimos de instalación y primera apertura."]
    });
    const verifyProduct = await db.execute({ sql: "SELECT id FROM products WHERE product_code='CERTIFICACIONESVE_DESKTOP' LIMIT 1" });
    certificacionesProductId = verifyProduct.rows[0]?.id ? String(verifyProduct.rows[0].id) : "";
  } else {
    await db.execute({
      sql: "UPDATE products SET product_code='CERTIFICACIONESVE_DESKTOP',status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [certificacionesProductId]
    });
  }
  // CertificacionesVE: resolver tag y asset del Release oficial, sin URLs de versiones fijas.
  try {
    const response = await fetch("https://api.github.com/repos/tauro110710/CertificacionesVE/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find((a) => /CertificacionesVE-Setup-[0-9.]+\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `CertificacionesVE v${version} · Windows · Instalador`, certificacionesProductId] });
      }
    }
  } catch { /* Mantener la última versión sincronizada si GitHub no responde. */ }
  // La ficha central de CertificacionesVE apunta a la versión publicada y verificada.
  // No se alteran planes, precios ni términos comerciales.
  // La telemetría solo necesita el registro de producto. No crea ni modifica
  // planes comerciales, precios, licencias o etiquetas de descarga.


  // SIFER360 Licorería: ficha central sincronizada con el Release oficial.
  const siferCode = "SIFER360_LICORERIA";
  const siferLookup = await db.execute({
    sql: "SELECT id FROM products WHERE product_code=? OR LOWER(TRIM(name)) LIKE 'sifer360%licorer%' ORDER BY CASE WHEN product_code=? THEN 0 ELSE 1 END,created_at,id LIMIT 1",
    args: [siferCode, siferCode]
  });
  let siferProductId = siferLookup.rows[0]?.id ? String(siferLookup.rows[0].id) : "prod-sifer360-licoreria";
  if (!siferLookup.rows[0]) {
    await db.execute({
      sql: "INSERT OR IGNORE INTO products (id,name,product_code,edition,version,description,status) VALUES (?,?,?,?,?,?, 'active')",
      args: [siferProductId, "SIFER360 Licorería", siferCode, "Aplicación de escritorio Windows", "1.1.14", "Sistema de punto de venta, inventario y gestión de licorería."]
    });
    const verify = await db.execute({ sql: "SELECT id FROM products WHERE product_code=? LIMIT 1", args: [siferCode] });
    siferProductId = verify.rows[0]?.id ? String(verify.rows[0].id) : siferProductId;
  } else {
    await db.execute({ sql: "UPDATE products SET name=?,product_code=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?", args: ["SIFER360 Licorería", siferCode, siferProductId] });
  }
  try {
    const response = await fetch("https://api.github.com/repos/fenixlife1978/Sifer360-licoreria/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find(a => /SIFER360-[0-9.]+-Instalador\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `Windows · v${version} · Instalador`, siferProductId] });
      }
    }
  } catch { /* Reintentar sincronización en el próximo arranque. */ }

  // Notaría VE: sincroniza versión y URL del instalador oficial de GitHub.
  const notariaCode = "NOTARIA_VE_DESKTOP";
  const notariaLookup = await db.execute({
    sql: "SELECT id FROM products WHERE product_code=? OR LOWER(TRIM(name))='notaría ve' OR LOWER(TRIM(name))='notaria ve' ORDER BY CASE WHEN product_code=? THEN 0 ELSE 1 END,created_at,id LIMIT 1",
    args: [notariaCode, notariaCode]
  });
  let notariaProductId = notariaLookup.rows[0]?.id ? String(notariaLookup.rows[0].id) : "prod-notaria-ve-desktop";
  if (!notariaLookup.rows[0]) {
    await db.execute({
      sql: "INSERT OR IGNORE INTO products (id,name,product_code,edition,version,description,status) VALUES (?,?,?,?,?,?, 'active')",
      args: [notariaProductId, "Notaría VE", notariaCode, "Aplicación de escritorio Windows", "1.0.11", "Sistema local de gestión y generación de documentos notariales."]
    });
    const verify = await db.execute({ sql: "SELECT id FROM products WHERE product_code=? LIMIT 1", args: [notariaCode] });
    notariaProductId = verify.rows[0]?.id ? String(verify.rows[0].id) : notariaProductId;
  } else {
    await db.execute({ sql: "UPDATE products SET name=?,product_code=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?", args: ["Notaría VE", notariaCode, notariaProductId] });
  }
  try {
    const response = await fetch("https://api.github.com/repos/fenixlife1978/NotariaVE/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find(a => /Notaria\.VE\.Setup\.[0-9.]+\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `Windows · v${version} · Instalador`, notariaProductId] });
      }
    }
  } catch { /* Reintentar sincronización en el próximo arranque. */ }

  const email = process.env.CRM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.CRM_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 12) throw new Error("CRM_ADMIN_PASSWORD debe tener al menos 12 caracteres.");
  const existing = await db.execute({ sql: "SELECT id FROM crm_users WHERE email = ? LIMIT 1", args: [email] });
  if (existing.rows.length) return;
  const passwordHash = await bcrypt.hash(password, 12);
  await db.execute({ sql: "INSERT INTO crm_users (id,email,password_hash,role,active) VALUES (?,?,?,'admin',1)", args: [randomUUID(), email, passwordHash] });
}
