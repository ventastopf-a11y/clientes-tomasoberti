// Cruce de los comprobantes de Contabilium con los clientes de la cartera (v1: cada cliente es un documento JSON).
// Solo entran comprobantes de clientes que ya están cargados: nunca se crean clientes.
// No depende de Supabase: se prueba con datos falsos.
import { aFila, aItems, cuitDe, esVenta, tramos, type Api, type Fila, type Item } from './contabilium.ts';

// deno-lint-ignore no-explicit-any
export type Cliente = Record<string, any>;
export type Compra = {
  f: string; m: number | null; t?: string; n?: string; comp?: string; items?: unknown[];
  cb?: string; origen?: string; ajustes?: { id: string; f: string; numero: string; monto: number }[];
};

const txt = (v: unknown) => (v == null ? '' : String(v)).trim();
const digitos = (v: unknown) => txt(v).replace(/\D/g, '') || null;
const sinAcentos = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// "Gómez, Juan S.R.L." y "JUAN GOMEZ SRL" dan lo mismo: minúsculas, sin acentos ni signos, sin SA/SRL/SAS/SH, palabras ordenadas
export const nombreClave = (s: unknown) => [...new Set(sinAcentos(txt(s).toLowerCase().replace(/\./g, '')).split(/[^a-z0-9]+/)
  .filter(w => w && !['sa', 'srl', 'sas', 'sh'].includes(w)))].sort().join(' ');

// marcas que se reconocen en la descripción del artículo (las mismas que el lector de PDF de la app)
const MARCAS = [['INKIN REVO', 'Inkin Revo'], ['BUTTER', 'Butter'], ['INKPLAY', 'Inkplay'], ['VICE', 'VICE'], ['POPU', 'POPU'], ['AKARI', 'AKARI'], ['SPARK', 'Spark'], ['FILTER', 'Filter'], ['EMALLA', 'Emalla'], ['OCTOPUS', 'Octopus'], ['KWADRON', 'Kwadron'], ['BEETATTOO', 'Beetattoo'], ['DRAGONFLY', 'Dragonfly'], ['BLESSED', 'Blessed'], ['MAST', 'Mast'], ['WJX', 'WJX'], ['EZ', 'EZ'], ['DYNAMIC', 'Dynamic'], ['ETERNAL', 'Eternal'], ['CHEYENNE', 'Cheyenne'], ['RADIANT', 'Radiant'], ['WORLD FAMOUS', 'World Famous'], ['INTENZE', 'Intenze'], ['SOLONG', 'Solong'], ['BISHOP', 'Bishop'], ['FK IRONS', 'FK Irons']];
export const marcaDe = (d: string) => { const u = ' ' + d.toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' '; const m = MARCAS.find(([k]) => u.includes(' ' + k + ' ')); return m ? m[1] : ''; };

const NOMBRE_TIPO: Record<string, string> = { FC: 'Factura', NC: 'Nota de crédito', ND: 'Nota de débito' };
export const nombreTipo = (t: string) => `${NOMBRE_TIPO[t.slice(0, 2)] ?? t} ${t.slice(2)}`.trim();
// mismo formato que el lector de PDF de la app: FCB-00003-00001234
export const compDe = (f: Fila) => `${f.tipo_fc}-${f.numero}`;
const pvNro = (s: unknown) => { const m = txt(s).match(/(\d+)-(\d+)$/); return m ? `${Number(m[1])}-${Number(m[2])}` : null; };
const dias = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------- a qué cliente de la cartera corresponde un comprobante ----------
export function indice(clientes: Map<string, Cliente>) {
  const porId = new Map<string, string>(), porCuit = new Map<string, string[]>(), porNombre = new Map<string, string[]>();
  const sumar = (m: Map<string, string[]>, k: string, cid: string) => m.set(k, [...(m.get(k) ?? []), cid]);
  for (const [cid, c] of clientes) {
    if (txt(c.idContabilium)) porId.set(txt(c.idContabilium), cid);
    const cu = digitos(c.cuit); if (cu) sumar(porCuit, cu, cid);
    for (const n of [c.nombre, c.facturar]) {
      if (!txt(n) || /^no se factura/i.test(sinAcentos(txt(n)))) continue;
      const k = nombreClave(n); if (k) sumar(porNombre, k, cid);
    }
  }
  return { porId, porCuit, porNombre };
}
export type Indice = ReturnType<typeof indice>;

// Por Id de Contabilium; si no, por CUIT o por nombre, y solo si hay un único cliente posible sin otro Id ya vinculado
export function buscar(ix: Indice, clientes: Map<string, Cliente>, f: Fila): string | null {
  const ya = ix.porId.get(f.id_cliente_contabilium); if (ya) return ya;
  const unico = (l?: string[]) => { const u = [...new Set(l ?? [])]; return u.length === 1 && !txt(clientes.get(u[0])?.idContabilium) ? u[0] : null; };
  return (f.cuit ? unico(ix.porCuit.get(f.cuit)) : null) ?? unico(ix.porNombre.get(nombreClave(f.razon_social)));
}

// ---------- pasar un comprobante a la ficha ----------
export const yaEsta = (c: Cliente, idComp: string) =>
  (c.cbListos ?? []).includes(idComp) || (c.compras ?? []).some((p: Compra) => p.cb === idComp || (p.ajustes ?? []).some(a => a.id === idComp));

// Devuelve qué pasó: 'ya' (estaba), 'completada' (se sumó a una compra cargada a mano), 'nueva', 'ajuste' (NC/ND) o 'sin_factura'
export function aplicar(c: Cliente, f: Fila, items: Item[]): 'ya' | 'completada' | 'nueva' | 'ajuste' | 'sin_factura' {
  if (yaEsta(c, f.id_comprobante)) return 'ya';
  const compras: Compra[] = c.compras = Array.isArray(c.compras) ? c.compras : [];
  const pref = f.tipo_fc.slice(0, 2);
  const its = items.filter(x => x.concepto).map(x => ({ d: x.concepto, cod: x.codigo, mk: marcaDe(x.concepto), c: x.cantidad, pu: x.precio_unitario, s: x.subtotal }));
  if (pref === 'FC') {
    // la misma factura cargada a mano (por número, o por monto ±$1 y fecha ±3 días): se completa, no se duplica
    const clave = pvNro(f.numero);
    const p = compras.find(p => !p.cb && p.comp && /^FC/i.test(p.comp) && pvNro(p.comp) === clave)
      ?? compras.find(p => !p.cb && !txt(p.comp) && p.m != null && Math.abs(p.m - f.total_con_iva) <= 1 && dias(p.f, f.fecha) <= 3);
    if (p) {
      p.cb = f.id_comprobante;
      if (!txt(p.comp)) p.comp = compDe(f);
      if (!(p.items ?? []).length && its.length) p.items = its;
      return 'completada';
    }
    compras.push({ f: f.fecha, m: f.total_con_iva, t: 'mayorista', n: `${nombreTipo(f.tipo_fc)} ${f.numero}`, comp: compDe(f), items: its, cb: f.id_comprobante, origen: 'contabilium' });
    if (['Sin contactar', 'Contactado', 'Interesado', 'Inactivo'].includes(c.etapa ?? '')) c.etapa = 'Compró';
    return 'nueva';
  }
  // nota de crédito (resta) o de débito (suma): ajusta la factura asociada; si no viene, la del mismo monto (hasta 60 días antes) o la última anterior
  const monto = (pref === 'NC' ? -1 : 1) * Math.abs(f.total_con_iva);
  const antes = compras.filter(p => p.m != null && p.f <= f.fecha).sort((a, b) => b.f.localeCompare(a.f));
  const p = (f.id_asociado ? compras.find(p => p.cb === f.id_asociado) : undefined)
    ?? antes.find(p => Math.abs((p.m as number) + monto) <= 1 && dias(p.f, f.fecha) <= 60) ?? antes[0];
  if (!p) return 'sin_factura';
  p.m = r2((p.m as number) + monto);
  p.ajustes = [...(p.ajustes ?? []), { id: f.id_comprobante, f: f.fecha, numero: `${f.tipo_fc}-${f.numero}`, monto }];
  p.n = `${txt(p.n)} · ${nombreTipo(f.tipo_fc)} ${f.numero} (${monto < 0 ? '-' : '+'}$${Math.abs(monto).toLocaleString('es-AR')})`.replace(/^ · /, '');
  // anulada del todo: la compra sale de la ficha (queda anotada para no volver a cargarla)
  if (Math.abs(p.m) <= 1) {
    compras.splice(compras.indexOf(p), 1);
    c.cbListos = [...(c.cbListos ?? []), ...[p.cb, ...(p.ajustes ?? []).map(a => a.id)].filter(Boolean)];
  }
  return 'ajuste';
}

// CUIT y teléfono de Contabilium, solo si en la ficha están vacíos
export function completar(c: Cliente, d: { cuit: string | null; telefono: string }) {
  let cambio = false;
  if (!txt(c.cuit) && d.cuit) { c.cuit = d.cuit; cambio = true; }
  if (!txt(c.tel) && d.telefono) { c.tel = d.telefono; cambio = true; }
  return cambio;
}

// ---------- lo que la sincronización necesita de la base ----------
export type Base = {
  clientes(): Promise<Map<string, Cliente>>;
  ignorados(): Promise<Set<string>>;
  // vuelve a leer el cliente, aplica el cambio y lo guarda si cambió (así no pisa lo que se editó mientras tanto)
  modificar(cid: string, cambio: (c: Cliente) => boolean): Promise<void>;
  guardarPendientes(filas: Fila[]): Promise<void>;
  pendientesDe(idCb: string): Promise<Fila[]>;
  // un comprobante por cada cliente de Contabilium sin vincular (para volver a intentar el cruce)
  clientesPendientes(): Promise<Fila[]>;
  borrarPendientes(idCb: string): Promise<void>;
};
export type Resumen = { leidos: number; nuevas: number; completadas: number; ajustes: number; vinculados: number; sin_vincular: number };
const resumen = (): Resumen => ({ leidos: 0, nuevas: 0, completadas: 0, ajustes: 0, vinculados: 0, sin_vincular: 0 });
const orden = (a: Fila, b: Fila) => a.fecha.localeCompare(b.fecha) || (a.tipo_fc.startsWith('FC') ? -1 : 1) - (b.tipo_fc.startsWith('FC') ? -1 : 1);
const itemsDe = async (api: Api, f: Fila, lista: unknown) => aItems(f.id_comprobante, Array.isArray(lista) ? lista : (await api.detalle(f.id_comprobante)).Items);

// Guarda en un cliente varios comprobantes (y, si se vincula ahora, su Id, CUIT y teléfono)
async function pasar(base: Base, r: Resumen, cid: string, lote: { f: Fila; items: Item[] }[], vinculo?: { idCb: string; cuit: string | null; telefono: string }) {
  await base.modificar(cid, c => {
    let cambio = false;
    if (vinculo) {
      if (txt(c.idContabilium) && txt(c.idContabilium) !== vinculo.idCb) return false; // se vinculó a otro mientras tanto
      if (!txt(c.idContabilium)) { c.idContabilium = vinculo.idCb; cambio = true; }
      cambio = completar(c, vinculo) || cambio;
    }
    for (const { f, items } of lote.sort((a, b) => orden(a.f, b.f))) {
      if (f.cuit && !txt(c.cuit) && txt(c.idContabilium) === f.id_cliente_contabilium) { c.cuit = f.cuit; cambio = true; }
      const x = aplicar(c, f, items);
      if (x === 'nueva') r.nuevas++; else if (x === 'completada') r.completadas++; else if (x === 'ajuste') r.ajustes++;
      if (x !== 'ya' && x !== 'sin_factura') cambio = true;
    }
    return cambio;
  });
}

// Vincula a mano un cliente de Contabilium con uno de la cartera y le pasa sus comprobantes pendientes
export async function vincular({ api, base, idCb, cid }: { api: Api; base: Base; idCb: string; cid: string }) {
  const r = resumen();
  const lote: { f: Fila; items: Item[] }[] = [];
  for (const f of await base.pendientesDe(idCb)) lote.push({ f, items: await itemsDe(api, f, null) });
  const dc = await api.cliente(idCb).catch(() => ({} as Record<string, unknown>));
  await pasar(base, r, cid, lote, { idCb, cuit: cuitDe(dc) ?? lote.find(x => x.f.cuit)?.f.cuit ?? null, telefono: txt(dc.Telefono ?? dc.Celular) });
  await base.borrarPendientes(idCb);
  r.vinculados = 1;
  return r;
}

// Trae los comprobantes de un rango, de a una semana. Supabase corta la función a los 150 segundos:
// pasado `limiteMs` no empieza otra semana, y pasado `cortarMs` deja la semana a medias (sin guardar nada de ella)
// y devuelve desde dónde seguir. Lo ya pasado a las fichas no se repite.
export async function sincronizar({ api, base, desde, hasta, limiteMs = 70_000, cortarMs = 115_000, inicio = Date.now() }:
  { api: Api; base: Base; desde: string; hasta: string; limiteMs?: number; cortarMs?: number; inicio?: number }) {
  const r = { ...resumen(), paginas: 0, completo: true, siguiente: null as string | null, hasta_procesado: null as string | null };
  const clientes = await base.clientes(), ignorados = await base.ignorados();
  const ix = indice(clientes);
  const pendientes = new Set<string>();
  // clientes cargados a mano después: se cruzan con lo que había quedado sin vincular, aunque no tengan facturas nuevas
  for (const f of await base.clientesPendientes()) {
    if (ignorados.has(f.id_cliente_contabilium)) continue;
    const cid = buscar(ix, clientes, f);
    if (!cid) { pendientes.add(f.id_cliente_contabilium); continue; }
    (clientes.get(cid) as Cliente).idContabilium = f.id_cliente_contabilium; ix.porId.set(f.id_cliente_contabilium, cid);
    const x = await vincular({ api, base, idCb: f.id_cliente_contabilium, cid });
    for (const k of ['nuevas', 'completadas', 'ajustes', 'vinculados'] as const) r[k] += x[k];
  }
  semanas: for (const [d, h] of tramos(desde, hasta, 7)) {
    if (Date.now() - inicio > limiteMs) { r.completo = false; r.siguiente = d; break; }
    const lotes = new Map<string, { f: Fila; items: Item[] }[]>(), nuevosVinculos = new Map<string, string>(), sinCliente: Fila[] = [];
    // Se sigue de página en página mientras vengan llenas, aunque Contabilium informe menos páginas;
    // se corta si repite una página o si ya está pasando facturas anteriores al tramo (vienen de la más nueva a la más vieja).
    let anterior = '', tam = 0;
    for (let page = 1, paginas = 1; page <= paginas && page <= 3000; page++) {
      if (Date.now() - inicio > cortarMs) { r.completo = false; r.siguiente = d; break semanas; }
      const p = await api.pagina(d, h, page);
      if (!p.lista.length) break;
      const primero = txt(p.lista[0].Id);
      if (page > 1 && primero === anterior) break;
      anterior = primero;
      if (page === 1) tam = p.lista.length;
      paginas = Math.max(p.paginas, p.lista.length >= tam ? page + 1 : page);
      r.leidos += p.lista.length;
      r.paginas++;
      const fechas = p.lista.map(c => txt(c.FechaEmision).slice(0, 10)).filter(Boolean);
      if (fechas.length && fechas.every(x => x < d)) break;
      for (const c of p.lista) {
        if (!esVenta(c.TipoFc) || !txt(c.Id) || !txt(c.IdCliente)) continue;
        const f = aFila(c);
        if (f.fecha && (f.fecha < d || f.fecha > h)) continue; // fuera del tramo: lo lee el tramo que corresponde
        if (ignorados.has(f.id_cliente_contabilium)) continue;
        const cid = buscar(ix, clientes, f);
        if (!cid) { sinCliente.push(f); pendientes.add(f.id_cliente_contabilium); continue; }
        const cli = clientes.get(cid) as Cliente;
        if (!txt(cli.idContabilium)) { cli.idContabilium = f.id_cliente_contabilium; ix.porId.set(f.id_cliente_contabilium, cid); nuevosVinculos.set(cid, f.id_cliente_contabilium); }
        if (yaEsta(cli, f.id_comprobante)) continue;
        lotes.set(cid, [...(lotes.get(cid) ?? []), { f, items: await itemsDe(api, f, c.Items) }]);
      }
    }
    if (sinCliente.length) await base.guardarPendientes(sinCliente);
    for (const cid of new Set([...lotes.keys(), ...nuevosVinculos.keys()])) {
      const idCb = nuevosVinculos.get(cid);
      if (!idCb) { await pasar(base, r, cid, lotes.get(cid) ?? []); continue; }
      // se vinculó solo en esta corrida: también pasan sus comprobantes que habían quedado pendientes
      const lote = lotes.get(cid) ?? [];
      for (const f of await base.pendientesDe(idCb)) if (!lote.some(x => x.f.id_comprobante === f.id_comprobante)) lote.push({ f, items: await itemsDe(api, f, null) });
      const dc = await api.cliente(idCb).catch(() => ({} as Record<string, unknown>));
      await pasar(base, r, cid, lote, { idCb, cuit: cuitDe(dc) ?? lote.find(x => x.f.cuit)?.f.cuit ?? null, telefono: txt(dc.Telefono ?? dc.Celular) });
      await base.borrarPendientes(idCb);
      pendientes.delete(idCb);
      r.vinculados++;
    }
    r.hasta_procesado = h;
  }
  r.sin_vincular = pendientes.size;
  return r;
}
