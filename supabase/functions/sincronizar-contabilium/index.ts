// Función del servidor (Supabase Edge Function): trae las facturas de Contabilium y las pasa a las fichas de la cartera.
// Solo entran comprobantes de clientes que ya están cargados; el resto queda en "sin vincular" para revisarlo a mano.
//
// Secretos (Supabase → Edge Functions → Secrets). Nunca van en el código ni en el navegador:
//   CONTABILIUM_EMAIL, CONTABILIUM_API_KEY  → acceso a Contabilium
//   CLAVE_SINCRONIZACION                    → la usa la tarea programada diaria para llamar a esta función
//   (SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo)
//
// Quién la puede llamar: la tarea diaria (con CLAVE_SINCRONIZACION) o un usuario de `permitidos` desde la app.
// Pedido (JSON, todo opcional):
//   {}                                         → desde la última carga (o los últimos 7 días) hasta hoy
//   { "desde": "2025-01-01", "hasta": "..." }  → ese rango (el historial se carga de a tramos)
//   { "prueba": true }                         → no guarda nada: muestra una factura de la cartera con todos sus campos
//   { "vincular": { "id_cliente": "123", "cid": "c-..." } } → vincula a mano y pasa sus comprobantes
//   { "ignorar": { "id_cliente": "123", "razon_social": "..." } } → no es de la cartera: no vuelve a aparecer
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { crearApi, hoyAR, aFila, esVenta, type Fila } from './contabilium.ts';
import { sincronizar, vincular, indice, buscar, type Base, type Cliente } from './cartera.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const responder = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const restarDias = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const fecha = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
const txt = (v: unknown) => (v == null ? '' : String(v)).trim();

async function autorizado(req: Request) {
  const clave = env('CLAVE_SINCRONIZACION');
  if (clave && req.headers.get('x-clave-sincronizacion') === clave) return true;
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth) return false;
  const usuario = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await usuario.rpc('es_permitido');
  return !error && data === true;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!(await autorizado(req))) return responder({ error: 'No autorizado' }, 401);
  if (!env('CONTABILIUM_EMAIL') || !env('CONTABILIUM_API_KEY')) return responder({ error: 'Faltan los secretos CONTABILIUM_EMAIL y CONTABILIUM_API_KEY en Supabase' }, 500);
  const pedido = await req.json().catch(() => ({})) as Record<string, unknown>;
  const api = crearApi({ email: env('CONTABILIUM_EMAIL'), apiKey: env('CONTABILIUM_API_KEY') });
  const hoy = hoyAR();

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const ok = async <T>(p: PromiseLike<{ data: T; error: { message: string } | null }>) => { const { data, error } = await p; if (error) throw new Error(error.message); return data; };

  const base: Base = {
    async clientes() {
      const m = new Map<string, Cliente>();
      for (let desde = 0; ; desde += 1000) {
        const filas = await ok(db.from('clientes').select('id, data').order('id').range(desde, desde + 999)) as { id: string; data: Cliente }[];
        for (const f of filas) m.set(f.id, f.data ?? {});
        if (filas.length < 1000) return m;
      }
    },
    async ignorados() {
      return new Set((await ok(db.from('contabilium_ignorados').select('id_cliente')) as { id_cliente: string }[]).map(x => x.id_cliente));
    },
    async modificar(cid, cambio) {
      const [fila] = await ok(db.from('clientes').select('data').eq('id', cid)) as { data: Cliente }[];
      if (!fila) return;
      const data = fila.data ?? {};
      if (cambio(data)) await ok(db.from('clientes').update({ data, updated_at: new Date().toISOString() }).eq('id', cid));
    },
    async guardarPendientes(filas) {
      const rows = filas.map(f => ({ id_comprobante: f.id_comprobante, id_cliente: f.id_cliente_contabilium, razon_social: f.razon_social, cuit: f.cuit, numero: f.numero, tipo: f.tipo_fc, fecha: f.fecha || null, total: f.total_con_iva }));
      for (let i = 0; i < rows.length; i += 500) await ok(db.from('contabilium_pendientes').upsert(rows.slice(i, i + 500), { onConflict: 'id_comprobante' }));
    },
    async pendientesDe(idCb) {
      const filas = await ok(db.from('contabilium_pendientes').select('*').eq('id_cliente', idCb).order('fecha')) as Record<string, unknown>[];
      return filas.map((p): Fila => ({ id_comprobante: txt(p.id_comprobante), id_cliente_contabilium: txt(p.id_cliente), razon_social: txt(p.razon_social), cuit: (p.cuit as string) ?? null,
        numero: txt(p.numero), tipo_fc: txt(p.tipo), fecha: txt(p.fecha), total_con_iva: Number(p.total) || 0, total_sin_iva: null }));
    },
    async clientesPendientes() {
      const filas = await ok(db.from('contabilium_sin_vincular').select('id_cliente, razon_social, cuit')) as Record<string, unknown>[];
      return filas.map((p): Fila => ({ id_comprobante: '', id_cliente_contabilium: txt(p.id_cliente), razon_social: txt(p.razon_social), cuit: (p.cuit as string) ?? null,
        numero: '', tipo_fc: '', fecha: '', total_con_iva: 0, total_sin_iva: null }));
    },
    async borrarPendientes(idCb) { await ok(db.from('contabilium_pendientes').delete().eq('id_cliente', idCb)); },
  };

  // modo prueba: no guarda nada. Diagnóstico de los últimos 7 días: páginas, fechas, qué cruza con la cartera
  // y las facturas más grandes con el nombre tal como figura en Contabilium.
  if (pedido.prueba) {
    try {
      const clientes = await base.clientes(), ix = indice(clientes), desde = restarDias(hoy, 7);
      const lineas: string[] = [], ventas: { f: Fila; cid: string | null }[] = [];
      let informa = 0, leidas = 0, anterior = '', tam = 0;
      for (let page = 1, paginas = 1; page <= paginas && page <= 60; page++) {
        const p = await api.pagina(desde, hoy, page);
        if (page === 1) informa = p.paginas;
        if (!p.lista.length) { lineas.push(`página ${page}: vacía`); break; }
        const primero = txt(p.lista[0].Id);
        if (page > 1 && primero === anterior) { lineas.push(`página ${page}: repite la anterior`); break; }
        anterior = primero; if (page === 1) tam = p.lista.length;
        paginas = Math.max(p.paginas, p.lista.length >= tam ? page + 1 : page);
        leidas++;
        const fs = p.lista.map(c => txt(c.FechaEmision).slice(0, 10)).sort();
        lineas.push(`página ${page}: ${p.lista.length} del ${fs[0]} al ${fs.at(-1)}`);
        for (const c of p.lista) if (esVenta(c.TipoFc)) { const f = aFila(c); ventas.push({ f, cid: buscar(ix, clientes, f) }); }
        if (fs.every(x => x < desde)) break;
      }
      const cruzan = ventas.filter(v => v.cid);
      const grandes = [...ventas].sort((a, b) => b.f.total_con_iva - a.f.total_con_iva).slice(0, 25);
      const ej = cruzan[0] ?? ventas[0];
      return responder({ ok: true, paginas: informa, en_esta_pagina: ventas.length, tipos: [...new Set(ventas.map(v => v.f.tipo_fc))],
        como_se_carga: ej ? { ...ej.f, razon_social: `${ej.f.razon_social}${ej.cid ? ` (en la cartera: ${clientes.get(ej.cid)?.nombre})` : ' (no cruza con la cartera)'}` } : null,
        campos_comprobante: [`Desde ${desde}: Contabilium informa ${informa} páginas; se leyeron ${leidas}; ${ventas.length} facturas/notas`, ...lineas,
          `CRUZAN CON LA CARTERA: ${cruzan.length}`, ...cruzan.slice(0, 40).map(v => `${v.f.razon_social} → ${clientes.get(v.cid as string)?.nombre} (${v.f.fecha} $${v.f.total_con_iva})`)],
        campos_cliente: [`LAS 25 MÁS GRANDES DE LA SEMANA`, ...grandes.map(v => `${v.f.razon_social} · ${v.f.tipo_fc} ${v.f.fecha} · $${v.f.total_con_iva}${v.cid ? ' · cruza' : ''}`)] });
    } catch (e) { return responder({ ok: false, error: String((e as Error).message) }, 502); }
  }

  try {
    // vincular a mano o marcar como "no es de la cartera"
    const v = pedido.vincular as Record<string, unknown> | undefined;
    if (v) {
      const idCb = txt(v.id_cliente), cid = txt(v.cid);
      if (!idCb || !cid) return responder({ error: 'Falta el cliente' }, 400);
      const clientes = await base.clientes();
      const c = clientes.get(cid);
      if (!c) return responder({ error: 'Ese cliente no está en la cartera' }, 400);
      if (txt(c.idContabilium) && txt(c.idContabilium) !== idCb) return responder({ error: `${c.nombre} ya está vinculado a otro cliente de Contabilium` }, 400);
      const otro = [...clientes].find(([id, x]) => id !== cid && txt(x.idContabilium) === idCb);
      if (otro) return responder({ error: `Ese cliente de Contabilium ya está vinculado a ${otro[1].nombre}` }, 400);
      return responder({ ok: true, ...(await vincular({ api, base, idCb, cid })) });
    }
    const ig = pedido.ignorar as Record<string, unknown> | undefined;
    if (ig) {
      const idCb = txt(ig.id_cliente);
      if (!idCb) return responder({ error: 'Falta el cliente' }, 400);
      await ok(db.from('contabilium_ignorados').upsert({ id_cliente: idCb, razon_social: txt(ig.razon_social) }));
      await base.borrarPendientes(idCb);
      return responder({ ok: true });
    }

    // rango: el pedido, o desde la fecha más reciente ya cargada sin error (con 3 días de margen), o los últimos 7 días
    let desde = fecha(pedido.desde);
    const hasta = fecha(pedido.hasta) ?? hoy;
    if (!desde) {
      const ult = (await ok(db.from('contabilium_cargas').select('hasta').is('error', null).not('fin', 'is', null).order('hasta', { ascending: false }).limit(1))) as { hasta: string }[] ?? [];
      desde = ult[0]?.hasta ? restarDias(ult[0].hasta, 3) : restarDias(hoy, 7);
    }
    if (desde > hasta) return responder({ error: 'La fecha "desde" es posterior a "hasta"' }, 400);

    const [registro] = await ok(db.from('contabilium_cargas').insert({ desde, hasta }).select('id')) as { id: number }[];
    try {
      const r = await sincronizar({ api, base, desde, hasta });
      await ok(db.from('contabilium_cargas').update({ fin: new Date().toISOString(), hasta: r.hasta_procesado ?? desde, leidos: r.leidos, nuevas: r.nuevas, completadas: r.completadas, vinculados: r.vinculados }).eq('id', registro.id));
      return responder({ ok: true, desde, hasta, ...r, consultas: api.consultas() });
    } catch (e) {
      const msg = String((e as Error).message);
      await db.from('contabilium_cargas').update({ fin: new Date().toISOString(), error: msg }).eq('id', registro.id);
      throw e;
    }
  } catch (e) {
    return responder({ ok: false, error: String((e as Error).message) }, 502);
  }
});
