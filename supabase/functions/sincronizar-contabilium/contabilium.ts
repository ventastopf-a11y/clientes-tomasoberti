// Cliente de la API de Contabilium. No depende de Supabase: se prueba con datos falsos.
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
  id_asociado?: string; // la factura que anula una nota de crédito o de débito
};
export type Item = { id_comprobante: string; codigo: string; concepto: string; cantidad: number | null; precio_unitario: number | null; subtotal: number | null };

const txt = (v: unknown) => (v == null ? '' : String(v)).trim();
// Contabilium manda los importes como número (1347.10) o como texto con formato argentino ("64.050,00")
export const num = (v: unknown) => {
  if (v == null || txt(v) === '') return null;
  const s = txt(v);
  const n = typeof v === 'number' ? v : Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) ? n : null;
};
const digitos = (v: unknown) => txt(v).replace(/\D/g, '') || null;
// número con punto de venta, como en el PDF: 00003-00001234 (Contabilium a veces lo manda aparte)
export const numeroDe = (c: Json) => {
  const n = txt(c.Numero);
  if (!n || n.includes('-') || !txt(c.PuntoVenta)) return n;
  return `${txt(c.PuntoVenta).padStart(5, '0')}-${n.padStart(8, '0')}`;
};
// Facturas, notas de crédito y de débito. Cotizaciones y presupuestos no (la API ignora el filtro por tipo).
export const esVenta = (tipo: unknown) => /^(FC|NC|ND)/i.test(txt(tipo));
export const cuitDe = (c: Json) => digitos(c.NroDoc ?? c.NroDocumento ?? c.Cuit ?? c.CUIT ?? c.ClienteNroDoc ?? null);

export function aFila(c: Json): Fila {
  return {
    id_comprobante: txt(c.Id), id_cliente_contabilium: txt(c.IdCliente), razon_social: txt(c.RazonSocial), cuit: cuitDe(c),
    numero: numeroDe(c), tipo_fc: txt(c.TipoFc).toUpperCase(), fecha: txt(c.FechaEmision).slice(0, 10),
    // en Contabilium "Neto" es el total final (con IVA) y "Bruto" el importe sin IVA
    total_con_iva: num(c.ImporteTotalNeto) ?? 0, total_sin_iva: num(c.ImporteTotalBruto),
    id_asociado: txt(c.IdComprobanteAsociado).replace(/^0$/, '') || undefined,
  };
}
// Los artículos traen precio unitario sin IVA, cantidad, % de IVA y % de bonificación: se pasan a importes con IVA,
// igual que el total de la compra
const r2 = (n: number) => Math.round(n * 100) / 100;
export const aItems = (id: string, items: unknown) => (Array.isArray(items) ? items : []).map((i: Json): Item => {
  const cant = num(i.Cantidad), pu = num(i.PrecioUnitario), iva = 1 + (num(i.Iva) ?? 0) / 100, bonif = 1 - (num(i.Bonificacion) ?? 0) / 100;
  const puIva = pu == null ? null : r2(pu * iva * bonif);
  return { id_comprobante: id, codigo: txt(i.Codigo), concepto: txt(i.Concepto), cantidad: cant, precio_unitario: puIva,
    subtotal: num(i.Subtotal) ?? (puIva != null && cant != null ? r2(puIva * cant) : null) };
});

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
