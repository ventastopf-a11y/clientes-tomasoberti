// Función del servidor (Supabase Edge Function): trae las facturas de Contabilium y las pasa a la cartera.
//
// Secretos (Supabase → Edge Functions → Secrets). Nunca van en el código ni en el navegador:
//   CONTABILIUM_EMAIL, CONTABILIUM_API_KEY  → acceso a Contabilium
//   CLAVE_SINCRONIZACION                    → la usa la tarea programada diaria para llamar a esta función
//   (SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo)
//
// Quién la puede llamar: la tarea diaria (con CLAVE_SINCRONIZACION) o un usuario de `permitidos` desde la app.
// Pedido (JSON, todo opcional):
//   {}                                   → desde la última sincronización (o los últimos 7 días) hasta hoy
//   { "desde": "2025-01-01", "hasta": "2025-03-31" } → ese rango (la carga del historial se hace de a tramos)
//   { "prueba": true }                   → no guarda nada: muestra los campos que devuelve Contabilium
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { crearApi, sincronizar, hoyAR, aFila, cuitDe, type Base } from './contabilium.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const responder = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const restarDias = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const fecha = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);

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

  // modo prueba: muestra qué campos trae Contabilium, sin guardar nada
  if (pedido.prueba) {
    try {
      const { lista, paginas } = await api.pagina(restarDias(hoy, 30), hoy, 1);
      const primero = lista[0] ?? {};
      const cliente = primero.IdCliente ? await api.cliente(String(primero.IdCliente)).catch(e => ({ error: String(e.message) })) : {};
      return responder({ ok: true, paginas, en_esta_pagina: lista.length, campos_comprobante: Object.keys(primero), como_se_carga: lista[0] ? aFila(primero) : null,
        trae_items: Array.isArray(primero.Items), campos_item: Array.isArray(primero.Items) && primero.Items[0] ? Object.keys(primero.Items[0]) : [],
        campos_cliente: Object.keys(cliente), cuit_cliente: cuitDe(cliente as Record<string, unknown>), tipos: [...new Set(lista.map(c => c.TipoFc))] });
    } catch (e) { return responder({ ok: false, error: String((e as Error).message) }, 502); }
  }

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const ok = async <T>(p: PromiseLike<{ data: T; error: { message: string } | null }>) => { const { data, error } = await p; if (error) throw new Error(error.message); return data; };

  // rango: el pedido, o desde la última sincronización sin error (con 3 días de margen), o los últimos 7 días
  let desde = fecha(pedido.desde), hasta = fecha(pedido.hasta) ?? hoy;
  if (!desde) {
    const ult = (await ok(db.from('sincronizaciones').select('hasta').is('error', null).not('fin', 'is', null).order('fin', { ascending: false }).limit(1))) ?? [];
    desde = ult[0]?.hasta ? restarDias(ult[0].hasta, 3) : restarDias(hoy, 7);
  }
  if (desde > hasta) return responder({ error: 'La fecha "desde" es posterior a "hasta"' }, 400);

  const base: Base = {
    async deLaCartera(ids, nombres, cuits) {
      return new Set(await ok(db.rpc('de_la_cartera', { p_ids: ids, p_nombres: nombres, p_cuits: cuits })) as string[]);
    },
    async guardar(filas, items) {
      for (let i = 0; i < filas.length; i += 500) await ok(db.from('comprobantes_pendientes').upsert(filas.slice(i, i + 500), { onConflict: 'id_comprobante' }));
      const conItems = [...new Set(items.map(x => x.id_comprobante))];
      for (let i = 0; i < conItems.length; i += 200) await ok(db.from('items_pendientes').delete().in('id_comprobante', conItems.slice(i, i + 200)));
      for (let i = 0; i < items.length; i += 500) await ok(db.from('items_pendientes').insert(items.slice(i, i + 500)));
    },
    async pasar() { return (await ok(db.rpc('pasar_comprobantes')) as never[])[0]; },
    async vinculados() {
      const filas = await ok(db.from('clientes').select('id_contabilium').not('id_contabilium', 'is', null)) as { id_contabilium: string }[];
      return new Set(filas.map(f => f.id_contabilium));
    },
    async completarCliente(idCb, d) {
      const [c] = await ok(db.from('clientes').select('id, cuit').eq('id_contabilium', idCb)) as { id: string; cuit: string | null }[];
      if (!c) return;
      if (!c.cuit && d.cuit) await ok(db.from('clientes').update({ cuit: d.cuit }).eq('id', c.id));
      if (!d.email && !d.telefono) return;
      const ya = await ok(db.from('contactos').select('telefono, email').eq('cliente_id', c.id)) as { telefono: string; email: string }[];
      const dig = (s: string) => s.replace(/\D/g, '').slice(-8);
      const repetido = ya.some(x => (d.email && x.email.toLowerCase() === d.email.toLowerCase()) || (d.telefono && dig(x.telefono) && dig(x.telefono) === dig(d.telefono)));
      if (!repetido) await ok(db.from('contactos').insert({ cliente_id: c.id, nombre: d.nombre, rol: 'Datos de Contabilium', telefono: d.telefono, email: d.email }));
    },
  };

  const [registro] = await ok(db.from('sincronizaciones').insert({ desde, hasta }).select('id')) as { id: number }[];
  try {
    const r = await sincronizar({ api, base, desde, hasta });
    await ok(db.rpc('generar_tareas'));
    await ok(db.from('sincronizaciones').update({
      fin: new Date().toISOString(), hasta: r.hasta_procesado ?? desde, comprobantes_leidos: r.leidos, pedidos_nuevos: r.pedidos_nuevos,
    }).eq('id', registro.id));
    return responder({ ok: true, desde, hasta, ...r, consultas: api.consultas() });
  } catch (e) {
    const msg = String((e as Error).message);
    await db.from('sincronizaciones').update({ fin: new Date().toISOString(), error: msg }).eq('id', registro.id);
    return responder({ ok: false, error: msg }, 502);
  }
});
