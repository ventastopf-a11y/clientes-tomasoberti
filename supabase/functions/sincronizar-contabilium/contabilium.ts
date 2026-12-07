// Lectura de comprobantes de Contabilium y armado de la carga. No depende de Supabase: se prueba con datos falsos.
//
// API de Contabilium (según la especificación; los nombres de campos se confirman con el modo "prueba"):
//   POST /token (client_credentials: correo + API Key) → access_token
//   GET  /api/comprobantes/search?fechaDesde&fechaHasta&page  (máx. 92 días por consulta, paginado)
//   GET  /api/comprobantes/getById?id=   (si la búsqueda no trae los Items)
//   GET  /api/clientes/{id}              (datos del cliente)
// Límite: unas 25 consultas cada 10 segundos.

export const API = 'https://rest.contabilium.com';

type Json = Record<string, unknown>;
export type Fila = {
  id_comprobante: string; id_cliente_contabilium: string; razon_social: string; cuit: string | null;
  numero: string; tipo_fc: string; fecha: string; total_con_iva: number; total_sin_iva: number | null;
};
export type Item = { id_comprobante: string; codigo: string; concepto: string; cantidad: number | null; precio_unitario: number | null; subtotal: number | null };

const txt = (v: unknown) => (v == null ? '' : String(v)).trim();
const num = (v: unknown) => { if (v == null || txt(v) === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const digitos = (v: unknown) => txt(v).replace(/\D/g, '') || null;
// Facturas, notas de crédito y de débito. Cotizaciones y presupuestos no (la API ignora el filtro por tipo).
export const esVenta = (tipo: unknown) => /^(FC|NC|ND)/i.test(txt(tipo));
export const cuitDe = (c: Json) => digitos(c.NroDoc ?? c.NroDocumento ?? c.Cuit ?? c.CUIT ?? c.ClienteNroDoc ?? null);

export function aFila(c: Json): Fila {
  return {
    id_comprobante: txt(c.Id), id_cliente_contabilium: txt(c.IdCliente), razon_social: txt(c.RazonSocial), cuit: cuitDe(c),
    numero: txt(c.Numero), tipo_fc: txt(c.TipoFc).toUpperCase(), fecha: txt(c.FechaEmision).slice(0, 10),
    total_con_iva: num(c.ImporteTotalBruto) ?? 0, total_sin_iva: num(c.ImporteTotalNeto),
  };
}
export const aItems = (id: string, items: unknown) => (Array.isArray(items) ? items : []).map((i: Json): Item => ({
  id_comprobante: id, codigo: txt(i.Codigo), concepto: txt(i.Concepto), cantidad: num(i.Cantidad), precio_unitario: num(i.PrecioUnitario), subtotal: num(i.Subtotal),
}));

// Partes de hasta `dias` días entre dos fechas (AAAA-MM-DD), ambas incluidas
export function tramos(desde: string, hasta: string, dias = 31) {
  const out: [string, string][] = [];
  const d = (s: string) => new Date(s + 'T12:00:00Z');
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  for (let a = d(desde); a <= d(hasta);) {
    const b = new Date(a); b.setUTCDate(b.getUTCDate() + dias - 1);
    const fin = b > d(hasta) ? d(hasta) : b;
    out.push([iso(a), iso(fin)]);
    a = new Date(fin); a.setUTCDate(a.getUTCDate() + 1);
  }
  return out;
}
export const hoyAR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });

// ---------- cliente de la API ----------
export function crearApi({ email, apiKey, fetch = globalThis.fetch, pausaMs = 420, esperar = (ms: number) => new Promise(r => setTimeout(r, ms)) }:
  { email: string; apiKey: string; fetch?: typeof globalThis.fetch; pausaMs?: number; esperar?: (ms: number) => Promise<unknown> }) {
  let token = '', ultima = 0, consultas = 0;
  const turno = async () => { const falta = ultima + pausaMs - Date.now(); if (falta > 0) await esperar(falta); ultima = Date.now(); consultas++; };
  async function pedirToken() {
    await turno();
    const r = await fetch(API + '/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: email, client_secret: apiKey }).toString(),
    });
    if (!r.ok) throw new Error(`Contabilium no aceptó el correo o la API Key (${r.status})`);
    token = txt(((await r.json()) as Json).access_token);
    if (!token) throw new Error('Contabilium no devolvió el token');
  }
  async function pedir(ruta: string): Promise<Json> {
    if (!token) await pedirToken();
    for (let intento = 0; ; intento++) {
      await turno();
      const r = await fetch(API + ruta, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
      if (r.status === 401 && intento === 0) { await pedirToken(); continue; }
      if ((r.status === 429 || r.status >= 500) && intento < 4) { await esperar(2000 * 2 ** intento); continue; }
      if (!r.ok) throw new Error(`Contabilium respondió ${r.status} en ${ruta.split('?')[0]}`);
      return (await r.json()) as Json;
    }
  }
  return {
    consultas: () => consultas,
    // una página de la búsqueda: { lista, paginas }
    async pagina(desde: string, hasta: string, page: number) {
      const r = await pedir(`/api/comprobantes/search?filtro=&fechaDesde=${desde}&fechaHasta=${hasta}&page=${page}`);
      const lista = (r.Items ?? r.items ?? []) as Json[];
      const paginas = Number(r.TotalPage ?? r.TotalPages ?? r.totalPage ?? 1) || 1;
      return { lista, paginas };
    },
    detalle: (id: string) => pedir(`/api/comprobantes/getById?id=${encodeURIComponent(id)}`),
    cliente: (id: string) => pedir(`/api/clientes/${encodeURIComponent(id)}`),
  };
}
export type Api = ReturnType<typeof crearApi>;

// ---------- lo que la sincronización necesita de la base ----------
export type Base = {
  deLaCartera(ids: string[], nombres: string[], cuits: (string | null)[]): Promise<Set<string>>;
  guardar(filas: Fila[], items: Item[]): Promise<void>;
  pasar(): Promise<{ pedidos_nuevos: number; clientes_vinculados: number; v1_reemplazados: number; clientes_sin_cruce: number }>;
  vinculados(): Promise<Set<string>>;
  completarCliente(idContabilium: string, datos: { cuit: string | null; email: string; telefono: string; nombre: string }): Promise<void>;
};

// Trae los comprobantes de un rango y los pasa a la cartera, de a un mes.
// Si se acerca el límite de tiempo, corta entre meses y devuelve desde dónde seguir.
export async function sincronizar({ api, base, desde, hasta, limiteMs = 110_000, inicio = Date.now() }:
  { api: Api; base: Base; desde: string; hasta: string; limiteMs?: number; inicio?: number }) {
  const r = { leidos: 0, ventas: 0, pedidos_nuevos: 0, clientes_vinculados: 0, v1_reemplazados: 0, clientes_sin_cruce: 0, completo: true, siguiente: null as string | null, hasta_procesado: null as string | null };
  const antes = await base.vinculados();
  for (const [d, h] of tramos(desde, hasta)) {
    if (Date.now() - inicio > limiteMs) { r.completo = false; r.siguiente = d; break; }
    const filas: Fila[] = [], items: Item[] = [];
    for (let page = 1, paginas = 1; page <= paginas; page++) {
      const p = await api.pagina(d, h, page);
      paginas = p.paginas;
      r.leidos += p.lista.length;
      const ventas = p.lista.filter(c => esVenta(c.TipoFc) && txt(c.Id) && txt(c.IdCliente));
      if (!ventas.length) { if (!p.lista.length) break; continue; }
      const nuestros = await base.deLaCartera(ventas.map(c => txt(c.IdCliente)), ventas.map(c => txt(c.RazonSocial)), ventas.map(c => cuitDe(c)));
      for (const c of ventas) {
        const f = aFila(c);
        filas.push(f);
        if (!nuestros.has(f.id_cliente_contabilium)) continue; // de otros clientes solo se guarda el comprobante, sin artículos
        const lista = Array.isArray(c.Items) ? c.Items : (await api.detalle(f.id_comprobante)).Items;
        items.push(...aItems(f.id_comprobante, lista));
      }
    }
    r.ventas += filas.length;
    if (filas.length) await base.guardar(filas, items);
    const x = await base.pasar();
    r.pedidos_nuevos += x.pedidos_nuevos; r.clientes_vinculados += x.clientes_vinculados; r.v1_reemplazados += x.v1_reemplazados;
    r.clientes_sin_cruce = x.clientes_sin_cruce;
    r.hasta_procesado = h;
  }
  // datos de los clientes que se vincularon en esta corrida (CUIT, teléfono, mail)
  const despues = await base.vinculados();
  for (const id of despues) {
    if (antes.has(id) || Date.now() - inicio > limiteMs + 20_000) continue;
    const c = await api.cliente(id);
    await base.completarCliente(id, { cuit: cuitDe(c), email: txt(c.Email), telefono: txt(c.Telefono ?? c.Celular), nombre: txt(c.RazonSocial) });
  }
  return r;
}
