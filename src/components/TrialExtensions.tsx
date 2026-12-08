"use client";

import { useCallback, useEffect, useState } from "react";

type Trial = { id: string; product_code: string; installation_hash: string; started_at: string; expires_at: string; status: string };

export default function TrialExtensions() {
  const [trials, setTrials] = useState<Trial[]>([]);
  const [days, setDays] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/product-trials/extend", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "No se pudieron cargar las pruebas.");
      setTrials(Array.isArray(data.trials) ? data.trials : []);
    } catch (e) { setError(e instanceof Error ? e.message : "Error de conexión."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function extend(trial: Trial) {
    const extraDays = Number(days[trial.id] || 7);
    if (!Number.isInteger(extraDays) || extraDays < 1 || extraDays > 365) {
      setError("Indica entre 1 y 365 días."); return;
    }
    if (!window.confirm(`¿Conceder ${extraDays} días adicionales de prueba a esta instalación? La acción quedará registrada en auditoría.`)) return;
    setBusy(trial.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/product-trials/extend", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trialId: trial.id, extraDays })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "No se pudo extender la prueba.");
      setNotice(`Extensión aplicada: +${data.extraDays} días. Nuevo vencimiento: ${new Date(data.expiresAt).toLocaleString("es-VE")}.`);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Error al extender la prueba."); }
    finally { setBusy(""); }
  }

  return <main className="trial-admin">
    <header><div><p className="eyebrow">CRM-SICOVEN · CERTIFICACIONESVE</p><h1>Extensiones de prueba</h1><p>Concede días adicionales a clientes potenciales incluso después de vencer las 48 horas iniciales. La autorización se firma al consultar desde la aplicación cliente.</p></div><button onClick={() => void load()} disabled={loading}>Actualizar</button></header>
    {notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}
    <section className="panel"><div className="heading"><h2>Instalaciones registradas</h2><span>{loading ? "Cargando…" : trials.length + " pruebas"}</span></div>
      {loading ? <p>Consultando base de datos…</p> : trials.length === 0 ? <p>No hay pruebas registradas todavía.</p> :
      <div className="table-wrap"><table><thead><tr><th>Producto</th><th>ID prueba</th><th>Equipo (hash)</th><th>Inicio</th><th>Vencimiento actual</th><th>Estado</th><th>Extender</th></tr></thead><tbody>
      {trials.map(t => <tr key={t.id}><td>{t.product_code}</td><td><code>{t.id}</code></td><td><code>{t.installation_hash.slice(0,16)}…</code></td><td>{new Date(t.started_at).toLocaleString("es-VE")}</td><td>{new Date(t.expires_at).toLocaleString("es-VE")}</td><td><span className={Date.parse(t.expires_at)>Date.now()?"active":"expired"}>{Date.parse(t.expires_at)>Date.now()?"Vigente":"Vencida"} · {t.status}</span></td><td><div className="extend"><input aria-label="Días adicionales" type="number" min="1" max="365" value={days[t.id] || "7"} onChange={e => setDays(v => ({...v,[t.id]:e.target.value}))}/><button disabled={busy!==""} onClick={() => void extend(t)}>{busy===t.id?"Guardando…":"Conceder días"}</button></div></td></tr>)}
      </tbody></table></div>}
    </section>
    <style>{`.trial-admin{max-width:1450px;margin:0 auto;padding:30px clamp(14px,4vw,48px);color:#182536}.trial-admin header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:24px}.trial-admin h1{font-size:28px;margin:8px 0;color:#10243a}.trial-admin h2{font-size:16px;margin:0}.trial-admin p{font-size:12px;color:#667487;line-height:1.6}.eyebrow{font-size:10px;font-weight:800;letter-spacing:1.5px;color:#9a7610}.panel{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:20px}.heading{display:flex;justify-content:space-between;gap:10px;margin-bottom:16px}.heading span{font-size:11px;color:#667487}.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:12px 10px;border-bottom:1px solid #edf0f4;white-space:nowrap}th{font-size:10px;color:#667487;background:#f8fafc;text-transform:uppercase}code{font-size:10px}.extend{display:flex;gap:6px}.extend input{width:65px;border:1px solid #d8e1ea;border-radius:7px;padding:8px}.trial-admin button{background:#1d4ed8;color:#fff;border:0;border-radius:7px;padding:9px 12px;font-size:11px;font-weight:700}.trial-admin button:disabled{opacity:.6}.active{color:#167244}.expired{color:#b42318}.notice,.error{padding:11px;border-radius:8px;margin:12px 0}.notice{background:#e8f5ed;color:#247749}.error{background:#fff0ef;color:#a32b24}@media(max-width:600px){.trial-admin{padding:18px 12px}.trial-admin header{flex-direction:column}.panel{padding:12px}}`}</style>
  </main>;
}
