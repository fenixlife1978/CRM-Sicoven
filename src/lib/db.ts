import { createClient, type Client } from "@libsql/client";
import { randomUUID } from "node:crypto";

let client: Client | undefined;

export function getDb(): Client {
  if (client) return client;
  const url = process.env.TURSO_DATABASE_URL ?? process.env.DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN ?? process.env.DATABASE_AUTH_TOKEN;
  if (!url || !authToken) {
    if (process.env.NODE_ENV !== "production") {
      client = createClient({ url: "file:crm_sicoven.db" });
      return client;
    }
    throw new Error("Faltan TURSO_DATABASE_URL y TURSO_AUTH_TOKEN en el entorno.");
  }
  client = createClient({ url, authToken });
  return client;
}

export async function ensureSchema() {
  const db = getDb();
  await db.batch([
    { sql: `CREATE TABLE IF NOT EXISTS commercial_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)` },
    { sql: `CREATE TABLE IF NOT EXISTS crm_users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('person','company')),
      display_name TEXT NOT NULL, first_name TEXT, last_name TEXT, identity_document TEXT,
      personal_tax_id TEXT, legal_name TEXT, tax_id TEXT, trade_name TEXT, legal_representative TEXT,
      email TEXT, phone TEXT, address TEXT, notes TEXT, status TEXT NOT NULL DEFAULT 'active'
      CHECK(status IN ('active','inactive')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by TEXT NOT NULL REFERENCES crm_users(id)
    )` },
    { sql: `CREATE UNIQUE INDEX IF NOT EXISTS customers_person_identity_unique
      ON customers(identity_document) WHERE type='person' AND identity_document IS NOT NULL AND identity_document <> ''` },
    { sql: `CREATE UNIQUE INDEX IF NOT EXISTS customers_company_tax_unique
      ON customers(tax_id) WHERE type='company' AND tax_id IS NOT NULL AND tax_id <> ''` },
    { sql: `CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, edition TEXT, version TEXT, description TEXT,
      slogan TEXT, public_review TEXT, download_url TEXT, download_label TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS product_images (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      url TEXT NOT NULL, pathname TEXT NOT NULL, alt_text TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS commercial_plan_features (
      id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES commercial_plans(id) ON DELETE CASCADE,
      feature_text TEXT NOT NULL CHECK(length(trim(feature_text)) BETWEEN 1 AND 180),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE INDEX IF NOT EXISTS product_images_product_idx ON product_images(product_id,sort_order,created_at)` },
    { sql: `CREATE TABLE IF NOT EXISTS licenses (
      id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id),
      product_id TEXT NOT NULL REFERENCES products(id), license_key_hash TEXT NOT NULL UNIQUE,
      license_key_hint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','active','expired','revoked')),
      starts_at TEXT, expires_at TEXT, max_activations INTEGER NOT NULL DEFAULT 1 CHECK(max_activations > 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by TEXT NOT NULL REFERENCES crm_users(id)
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS license_types (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, duration_days INTEGER,
      max_activations INTEGER NOT NULL DEFAULT 1 CHECK(max_activations > 0),
      offline_days INTEGER NOT NULL DEFAULT 7 CHECK(offline_days BETWEEN 1 AND 30),
      support_terms TEXT, update_terms TEXT, extra_activation_terms TEXT,
      terms TEXT NOT NULL DEFAULT '', price_label TEXT, active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS activations (
      id TEXT PRIMARY KEY, license_id TEXT NOT NULL REFERENCES licenses(id),
      installation_id TEXT NOT NULL, device_label TEXT, device_fingerprint TEXT, status TEXT NOT NULL DEFAULT 'active'
      CHECK(status IN ('active','revoked')), activated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT, revoked_at TEXT, UNIQUE(license_id, installation_id)
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS auth_login_attempts (
      email TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL, blocked_until INTEGER
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS auth_login_ip_attempts (
      ip_hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL, blocked_until INTEGER
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS activation_ip_attempts (
      ip_hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL, blocked_until INTEGER
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY, user_id TEXT REFERENCES crm_users(id), action TEXT NOT NULL,
      entity_type TEXT NOT NULL, entity_id TEXT, metadata_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },

    { sql: `CREATE TABLE IF NOT EXISTS commercial_plans (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
      name TEXT NOT NULL, description TEXT, price_amount REAL NOT NULL CHECK(price_amount >= 0),
      currency TEXT NOT NULL DEFAULT 'USD', duration_days INTEGER,
      max_activations INTEGER NOT NULL DEFAULT 1 CHECK(max_activations > 0),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },

    { sql: `CREATE INDEX IF NOT EXISTS commercial_plan_features_order_idx
      ON commercial_plan_features(plan_id,sort_order,created_at)` },
    { sql: `CREATE TABLE IF NOT EXISTS payment_bank_accounts (
      id TEXT PRIMARY KEY, bank_code TEXT NOT NULL CHECK(bank_code IN ('BDV','MERCANTIL')),
      bank_name TEXT NOT NULL, holder_name TEXT NOT NULL, identity_document TEXT NOT NULL,
      phone_number TEXT NOT NULL, account_number TEXT, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS payment_reports (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
      plan_id TEXT NOT NULL REFERENCES commercial_plans(id), customer_type TEXT NOT NULL CHECK(customer_type IN ('person','company')),
      first_name TEXT, last_name TEXT, legal_name TEXT, identity_document TEXT NOT NULL,
      tax_id TEXT, email TEXT, phone TEXT NOT NULL, amount REAL NOT NULL CHECK(amount > 0),
      reference_last_six TEXT NOT NULL CHECK(length(reference_last_six)=6),
      payment_date TEXT NOT NULL, source_bank TEXT NOT NULL, destination_bank_id TEXT NOT NULL REFERENCES payment_bank_accounts(id),
      receipt_url TEXT, status TEXT NOT NULL DEFAULT 'pending_review' CHECK(status IN ('pending_review','approved','rejected')),
      review_note TEXT, reviewed_by TEXT REFERENCES crm_users(id), reviewed_at TEXT,
      customer_id TEXT REFERENCES customers(id), license_id TEXT REFERENCES licenses(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )` },
    { sql: `CREATE INDEX IF NOT EXISTS payment_reports_status_created_idx ON payment_reports(status, created_at DESC)` },
  ], "write");

  // Additive migrations for existing production databases; safe to run repeatedly.
  // Media gallery migration: existing photos remain images; new videos share the product gallery.
  const mediaColumns = await db.execute("PRAGMA table_info(product_images)");
  const existingMediaColumns = new Set(mediaColumns.rows.map((column) => String(column.name)));
  if (!existingMediaColumns.has("media_type")) await db.execute("ALTER TABLE product_images ADD COLUMN media_type TEXT NOT NULL DEFAULT 'image'");
  const productColumns = await db.execute("PRAGMA table_info(products)");
  const existingProductColumns = new Set(productColumns.rows.map((column) => String(column.name)));
  if (!existingProductColumns.has("product_code")) await db.execute("ALTER TABLE products ADD COLUMN product_code TEXT");
  if (!existingProductColumns.has("slogan")) await db.execute("ALTER TABLE products ADD COLUMN slogan TEXT");
  if (!existingProductColumns.has("public_review")) await db.execute("ALTER TABLE products ADD COLUMN public_review TEXT");
  if (!existingProductColumns.has("download_url")) await db.execute("ALTER TABLE products ADD COLUMN download_url TEXT");
  if (!existingProductColumns.has("download_label")) await db.execute("ALTER TABLE products ADD COLUMN download_label TEXT");
  if (!existingProductColumns.has("logo_url")) await db.execute("ALTER TABLE products ADD COLUMN logo_url TEXT");
  if (!existingProductColumns.has("icon_url")) await db.execute("ALTER TABLE products ADD COLUMN icon_url TEXT");
  await db.execute(`UPDATE products SET product_code = 'PRODUCT_' || UPPER(REPLACE(id, '-', '_'))
    WHERE product_code IS NULL OR TRIM(product_code) = ''`);
  await db.execute(`UPDATE products SET product_code = 'SICOVEN_DESKTOP'
    WHERE id = (SELECT id FROM products WHERE LOWER(TRIM(name)) LIKE 'sicoven%'
      ORDER BY created_at, id LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM products WHERE product_code = 'SICOVEN_DESKTOP')`);
  await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS products_product_code_unique ON products(product_code) WHERE product_code IS NOT NULL AND TRIM(product_code) <> ''");

  // Publicar Notaría VE en el catálogo de descargas con su instalador oficial estable.
  // Migración idempotente: reutiliza cualquier registro previo del mismo producto.
  const notariaProduct = await db.execute({
    sql: "SELECT id FROM products WHERE product_code='NOTARIAVE_DESKTOP' OR LOWER(TRIM(name)) IN ('notariave','notaría ve','notaria ve') ORDER BY CASE WHEN product_code='NOTARIAVE_DESKTOP' THEN 0 ELSE 1 END, created_at, id LIMIT 1"
  });
  const notariaProductId = notariaProduct.rows.length ? String(notariaProduct.rows[0].id) : "prod-notariave";
  if (notariaProduct.rows.length) {
    await db.execute({
      sql: "UPDATE products SET name='Notaría VE',product_code='NOTARIAVE_DESKTOP',edition='Aplicación de escritorio para notarías',description=COALESCE(NULLIF(description,''),'Sistema local de gestión notarial para Windows.'),status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [notariaProductId]
    });
  } else {
    await db.execute({
      sql: "INSERT OR IGNORE INTO products (id,name,product_code,edition,version,description,status) VALUES (?,?,?,?,?,?, 'active')",
      args: [notariaProductId,"Notaría VE","NOTARIAVE_DESKTOP","Aplicación de escritorio para notarías","1.0.4","Sistema local de gestión notarial para Windows."]
    });
  }
  // Actualizar versión y asset desde el Release estable del repositorio oficial.
  try {
    const response = await fetch("https://api.github.com/repos/fenixlife1978/NotariaVE/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const release = await response.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
      const version = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find((a) => /Notaria.*Setup.*[0-9.]+.*\.exe$/i.test(String(a.name || "")) && /^https:\/\/github\.com\//i.test(String(a.browser_download_url || "")));
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(version) && asset?.browser_download_url) {
        await db.execute({ sql: "UPDATE products SET version=?,download_url=?,download_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", args: [version, asset.browser_download_url, `Notaría VE v${version} · Windows · Instalador`, notariaProductId] });
      }
    }
  } catch { /* Conservar la última ficha válida si GitHub no responde. */ }

  // One-time release migration: update the existing SICOVEN desktop catalog record from 1.0.37 to 1.1.0.
  // Guarded by product_code and previous version so it never overwrites later releases or creates duplicates.
  const sicovenReleaseUpdate = await db.execute({
    sql: "UPDATE products SET version='1.1.0',download_url='https://github.com/fenixlife1978/sicoven-descargas/releases/download/v1.1.0/SICOVEN-Setup-1.1.0-x64.exe',download_label='Descargar SICOVEN 1.1.0',updated_at=CURRENT_TIMESTAMP WHERE (product_code='SICOVEN_DESKTOP' OR LOWER(TRIM(name))='sistema contable (sicoven)') AND version='1.0.37' AND status='active'",
  });
  if (sicovenReleaseUpdate.rowsAffected > 0) {
    const updatedSicoven = await db.execute({ sql: "SELECT id FROM products WHERE product_code='SICOVEN_DESKTOP' AND version='1.1.0' LIMIT 1" });
    if (updatedSicoven.rows.length) {
      await db.execute({
        sql: "INSERT INTO audit_log (id,user_id,action,entity_type,entity_id,metadata_json) VALUES (?,?,?,?,?,?)",
        args: [randomUUID(), null, "product_release_migrated", "product", String(updatedSicoven.rows[0].id), JSON.stringify({ product_code: "SICOVEN_DESKTOP", from_version: "1.0.37", to_version: "1.1.0", migration: "bootstrap" })]
      });
    }
  }


  await db.execute("CREATE TRIGGER IF NOT EXISTS products_assign_product_code\nAFTER INSERT ON products\nWHEN NEW.product_code IS NULL OR TRIM(NEW.product_code) = ''\nBEGIN\n  UPDATE products SET product_code = CASE\n    WHEN LOWER(TRIM(NEW.name)) LIKE 'sicoven%'\n      AND NOT EXISTS (SELECT 1 FROM products WHERE product_code = 'SICOVEN_DESKTOP')\n    THEN 'SICOVEN_DESKTOP'\n    ELSE 'PRODUCT_' || UPPER(REPLACE(NEW.id, '-', '_'))\n  END\n  WHERE id = NEW.id;\nEND");
  const activationColumns = await db.execute("PRAGMA table_info(activations)");
  const existingActivationColumns = new Set(activationColumns.rows.map((column) => String(column.name)));
  if (!existingActivationColumns.has("device_fingerprint")) await db.execute("ALTER TABLE activations ADD COLUMN device_fingerprint TEXT");
  await db.execute("CREATE INDEX IF NOT EXISTS activations_license_fingerprint_idx ON activations(license_id, device_fingerprint)");
  const licenseColumns = await db.execute("PRAGMA table_info(licenses)");
  const existingColumns = new Set(licenseColumns.rows.map((column) => String(column.name)));
  const migrations: string[] = [];
  if (!existingColumns.has("license_type_id")) migrations.push("ALTER TABLE licenses ADD COLUMN license_type_id TEXT REFERENCES license_types(id)");
  if (!existingColumns.has("license_type_name")) migrations.push("ALTER TABLE licenses ADD COLUMN license_type_name TEXT");
  if (!existingColumns.has("license_terms_json")) migrations.push("ALTER TABLE licenses ADD COLUMN license_terms_json TEXT");
  if (!existingColumns.has("offline_days")) migrations.push("ALTER TABLE licenses ADD COLUMN offline_days INTEGER NOT NULL DEFAULT 7");
  for (const sql of migrations) await db.execute(sql);

  const planColumns = await db.execute("PRAGMA table_info(license_types)");
  const existingPlanColumns = new Set(planColumns.rows.map((column) => String(column.name)));
  if (!existingPlanColumns.has("billing_cycle")) await db.execute("ALTER TABLE license_types ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT 'once'");
  if (!existingPlanColumns.has("price_amount")) await db.execute("ALTER TABLE license_types ADD COLUMN price_amount REAL NOT NULL DEFAULT 0");
  if (!existingPlanColumns.has("currency")) await db.execute("ALTER TABLE license_types ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
  if (!existingPlanColumns.has("expansion_price")) await db.execute("ALTER TABLE license_types ADD COLUMN expansion_price REAL NOT NULL DEFAULT 0");
  if (!existingPlanColumns.has("expansion_billing_cycle")) await db.execute("ALTER TABLE license_types ADD COLUMN expansion_billing_cycle TEXT NOT NULL DEFAULT 'once'");

  const licenseBillingColumns = await db.execute("PRAGMA table_info(licenses)");
  const existingBillingColumns = new Set(licenseBillingColumns.rows.map((column) => String(column.name)));
  if (!existingBillingColumns.has("billing_cycle")) await db.execute("ALTER TABLE licenses ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT 'once'");
  if (!existingBillingColumns.has("billing_amount")) await db.execute("ALTER TABLE licenses ADD COLUMN billing_amount REAL NOT NULL DEFAULT 0");
  if (!existingBillingColumns.has("currency")) await db.execute("ALTER TABLE licenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
  if (!existingBillingColumns.has("next_billing_at")) await db.execute("ALTER TABLE licenses ADD COLUMN next_billing_at TEXT");

  await db.execute(`CREATE TABLE IF NOT EXISTS license_capacity_changes (
    id TEXT PRIMARY KEY, license_id TEXT NOT NULL REFERENCES licenses(id),
    capacity_kind TEXT NOT NULL CHECK(capacity_kind IN ('devices','pos_terminals','users','branches')),
    previous_limit INTEGER NOT NULL, new_limit INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('administrative','paid')),
    billing_cycle TEXT NOT NULL DEFAULT 'once' CHECK(billing_cycle IN ('once','monthly','yearly')),
    unit_price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
    payment_status TEXT NOT NULL DEFAULT 'not_required' CHECK(payment_status IN ('not_required','pending','paid','waived')),
    notes TEXT, created_by TEXT REFERENCES crm_users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.execute(`CREATE TABLE IF NOT EXISTS license_billing_records (
    id TEXT PRIMARY KEY, license_id TEXT NOT NULL REFERENCES licenses(id),
    record_type TEXT NOT NULL CHECK(record_type IN ('initial','renewal','capacity_expansion','adjustment')),
    amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
    billing_cycle TEXT NOT NULL CHECK(billing_cycle IN ('once','monthly','yearly')),
    period_start TEXT, period_end TEXT, due_at TEXT, paid_at TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','void','overdue')),
    description TEXT, created_by TEXT REFERENCES crm_users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES crm_users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE, subscription_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await db.execute("CREATE INDEX IF NOT EXISTS admin_push_subscriptions_user_idx ON admin_push_subscriptions(user_id)");

  const paymentReferenceColumns = await db.execute("PRAGMA table_info(payment_reports)");
  const existingPaymentReferenceColumns = new Set(paymentReferenceColumns.rows.map((column) => String(column.name)));
  if (!existingPaymentReferenceColumns.has("reference_full")) {
    await db.execute("ALTER TABLE payment_reports ADD COLUMN reference_full TEXT");
  }
  // Backfill legacy reports with their known suffix only; never fabricate missing digits.
  await db.execute("UPDATE payment_reports SET reference_full = NULL WHERE reference_full = ''");

  const reportColumns = await db.execute("PRAGMA table_info(payment_reports)");
  const existingReportColumns = new Set(reportColumns.rows.map((column) => String(column.name)));
  if (!existingReportColumns.has("certificate_json")) await db.execute("ALTER TABLE payment_reports ADD COLUMN certificate_json TEXT");

  // Seed default product and commercial plans if database has no active products
  const prodCount = await db.execute("SELECT COUNT(*) AS count FROM products");
  if (Number(prodCount.rows[0]?.count || 0) === 0) {
    const prodId = "prod-sicoven";
    await db.execute({
      sql: "INSERT INTO products (id,name,product_code,edition,version,description,status) VALUES (?,?,?,?,?,?,'active')",
      args: [prodId, "Sicoven", "SICOVEN_DESKTOP", "Sistema contable", "2.0", "Sistema contable y administrativo integral para empresas"]
    });
    await db.execute({
      sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)",
      args: ["plan-basico", prodId, "Básico", "Ideal para pequeñas empresas y emprendedores.", 29, "USD", 1]
    });
    await db.execute({
      sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)",
      args: ["plan-profesional", prodId, "Profesional", "Para empresas en crecimiento con mayor control.", 49, "USD", 2]
    });
    await db.execute({
      sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)",
      args: ["plan-empresarial", prodId, "Empresarial", "La solución completa para grandes operaciones.", 79, "USD", 5]
    });
  } else {
    await db.execute("UPDATE products SET name = 'Sicoven', edition = 'Sistema contable' WHERE id = 'prod-sicoven'");
  }

  // Sincronizar SICOVEN desde el Release oficial. GitHub es la fuente de verdad;
  // nunca fijar una versión en el bootstrap ni degradar el catálogo por un fallo de red.
  try {
    const releaseResponse = await fetch("https://api.github.com/repos/tauro110710/Sicoven/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CRM-SICOVEN" },
      signal: AbortSignal.timeout(8000)
    });
    if (releaseResponse.ok) {
      const release = await releaseResponse.json() as {
        tag_name?: string; draft?: boolean; prerelease?: boolean;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const tag = String(release.tag_name || "").replace(/^v/i, "");
      const asset = (release.assets || []).find((item) =>
        /^SICOVEN-Setup-.*-x64\.exe$/i.test(String(item.name || "")) &&
        /^https:\/\/github\.com\//i.test(String(item.browser_download_url || ""))
      );
      if (!release.draft && !release.prerelease && /^\d+\.\d+\.\d+$/.test(tag) && asset?.browser_download_url) {
        await db.execute({
          sql: "UPDATE products SET name='Sicoven',edition='Sistema contable',version=?,download_url=?,download_label=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE product_code='SICOVEN_DESKTOP' OR id='prod-sicoven'",
          args: [tag, asset.browser_download_url, `Descarga gratuita · Instalador Windows · v${tag}`]
        });
      }
    }
  } catch {
    // Si GitHub no responde, conservar los metadatos de la última versión guardada.
  }

  // Producto SIFER360 LICORERÍA: independiente de SICOVEN y con planes comerciales propios.
  const siferProductResult = await db.execute({
    sql: "SELECT id FROM products WHERE id=? OR product_code=? OR LOWER(TRIM(name)) LIKE 'sifer360%' ORDER BY CASE WHEN product_code=? THEN 0 WHEN id=? THEN 1 ELSE 2 END,created_at,id LIMIT 1",
    args: ["prod-sifer360-licoreria", "SIFER360_LICORERIA", "SIFER360_LICORERIA", "prod-sifer360-licoreria"]
  });
  let siferProductId = siferProductResult.rows[0]?.id ? String(siferProductResult.rows[0].id) : "";
  if (!siferProductId) {
    siferProductId = "prod-sifer360-licoreria";
    await db.execute({
      sql: "INSERT INTO products (id,name,product_code,edition,version,description,slogan,public_review,download_url,download_label,status) VALUES (?,?,?,?,?,?,?,?,?,?, 'active')",
      args: [siferProductId, "SIFER360 Licorería", "SIFER360_LICORERIA", "Punto de venta y gestión para licorerías", "1.0.4", "Sistema de escritorio para ventas, caja, inventario, compras, cuentas por cobrar y pagar, contabilidad y control fiscal para licorerías.", "Control integral de tu licorería, con datos locales y operación LAN.", "Punto de venta y administración especializado en licorerías. SQLite local como fuente operativa y respaldo externo cifrado opcional.", "https://github.com/fenixlife1978/Sifer360-licoreria/releases/latest", "Descarga gratuita · Instalador Windows"]
    });
  } else {
    await db.execute({
      sql: "UPDATE products SET name='SIFER360 Licorería',product_code='SIFER360_LICORERIA',status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?",
      args: [siferProductId]
    });
  }
  // Retirar de la publicación el registro legado duplicado de SIFER360 Licorería.
  // Si conserva licencias o pagos, se archiva para mantener la trazabilidad; nunca debe seguir visible.
  const duplicateSiferId = "01c45af8-7061-4035-945b-88707bd86825";
  const duplicateSifer = await db.execute({
    sql: "SELECT id FROM products WHERE id=? LIMIT 1",
    args: [duplicateSiferId]
  });
  if (duplicateSifer.rows.length) {
    const [duplicateLicenses, duplicateReports] = await Promise.all([
      db.execute({ sql: "SELECT COUNT(*) AS count FROM licenses WHERE product_id=?", args: [duplicateSiferId] }),
      db.execute({ sql: "SELECT COUNT(*) AS count FROM payment_reports WHERE product_id=?", args: [duplicateSiferId] })
    ]);
    const duplicatePlans = await db.execute({
      sql: "SELECT id FROM commercial_plans WHERE product_id=?",
      args: [duplicateSiferId]
    });
    const planIds = duplicatePlans.rows.map((row) => String(row.id));
    let planReports = 0;
    for (const planId of planIds) {
      const result = await db.execute({
        sql: "SELECT COUNT(*) AS count FROM payment_reports WHERE plan_id=?",
        args: [planId]
      });
      planReports += Number(result.rows[0]?.count || 0);
    }
    const hasCommercialHistory =
      Number(duplicateLicenses.rows[0]?.count || 0) > 0 ||
      Number(duplicateReports.rows[0]?.count || 0) > 0 ||
      planReports > 0;

    if (hasCommercialHistory) {
      // Conserva relaciones históricas, pero impide que aparezca en el catálogo o tenga una descarga muerta.
      await db.execute({
        sql: "UPDATE products SET status='inactive',download_url=NULL,download_label=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        args: [duplicateSiferId]
      });
    } else {
      await db.batch([
        { sql: "DELETE FROM product_images WHERE product_id=?", args: [duplicateSiferId] },
        { sql: "DELETE FROM commercial_plan_features WHERE plan_id IN (SELECT id FROM commercial_plans WHERE product_id=?)", args: [duplicateSiferId] },
        { sql: "DELETE FROM commercial_plans WHERE product_id=?", args: [duplicateSiferId] },
        { sql: "DELETE FROM products WHERE id=?", args: [duplicateSiferId] }
      ], "write");
    }
  }

  const siferPlanCount = await db.execute({ sql: "SELECT COUNT(*) AS count FROM commercial_plans WHERE product_id=?", args: [siferProductId] });
  if (Number(siferPlanCount.rows[0]?.count || 0) === 0) {
    await db.batch([
      { sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)", args: ["plan-sifer360-basico", siferProductId, "Básico", "Para una licorería con operación de una caja.", 29, "USD", 1] },
      { sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)", args: ["plan-sifer360-profesional", siferProductId, "Profesional", "Para negocios con varias cajas y mayor capacidad operativa.", 49, "USD", 2] },
      { sql: "INSERT INTO commercial_plans (id,product_id,name,description,price_amount,currency,duration_days,max_activations,active) VALUES (?,?,?,?,?,?,30,?,1)", args: ["plan-sifer360-empresarial", siferProductId, "Empresarial", "Para operaciones ampliadas con hasta cinco equipos.", 79, "USD", 5] }
    ], "write");
  }
  const bankCount = await db.execute("SELECT COUNT(*) AS count FROM payment_bank_accounts");
  if (Number(bankCount.rows[0]?.count || 0) === 0) {
    await db.execute({
      sql: "INSERT INTO payment_bank_accounts (id,bank_code,bank_name,holder_name,identity_document,phone_number,account_number,active) VALUES (?,?,?,?,?,?,?,1)",
      args: ["bank-bdv", "BDV", "Banco de Venezuela", "EFASfreelancer C.A.", "V-13313521-5", "04125773996", "01020000000000000000"]
    });
    await db.execute({
      sql: "INSERT INTO payment_bank_accounts (id,bank_code,bank_name,holder_name,identity_document,phone_number,account_number,active) VALUES (?,?,?,?,?,?,?,1)",
      args: ["bank-mercantil", "MERCANTIL", "Banco Mercantil", "EFASfreelancer C.A.", "V-13313521-5", "04125773996", "01050000000000000000"]
    });
  }
}
