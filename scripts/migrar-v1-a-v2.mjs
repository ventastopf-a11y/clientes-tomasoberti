// Pasa los datos de la v1 a la estructura de la v2.
// Uso: node scripts/migrar-v1-a-v2.mjs respaldo-cartera-AAAA-MM-DD.json > seed-v2.sql
// El respaldo es el JSON que se descarga en la v1 desde Ajustes → Respaldo.
// El SQL resultante tiene datos de clientes: NO se sube al repositorio (está en .gitignore).
//
// Cómo se pasa cada cosa:
// - cliente v1 → clientes (mismo id, así los movimientos de cuenta corriente siguen apuntando bien)
// - teléfono / apodo → contactos
// - compras mayoristas → pedidos con origen "v1" (se reemplazan cuando entre la carga de Contabilium)
// - datos de trabajo de la v1 que la v2 no tiene como columna (marcas, forma de pago, pendientes,
//   compras minoristas, descuento por marca…) → se suman como texto a las notas, así no se pierde nada
// - historial de contactos → interacciones
// - próxima acción con fecha → tarea manual
// - sin compras mayoristas → estado_manual según la etapa
// - prospectos de la v1 → clientes en captación (prospecto / contactado / negociando / perdido)
// - movimientos → igual que en la v1
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const archivo = process.argv[2];
if (!archivo) { console.error('Falta el archivo de respaldo: node scripts/migrar-v1-a-v2.mjs respaldo.json > seed-v2.sql'); process.exit(1); }
const R = JSON.parse(readFileSync(archivo, 'utf8'));
const clientesV1 = R.clientes || {};
const hoy = new Date().toISOString().slice(0, 10);
const h = s => createHash('sha1').update(s).digest('hex').slice(0, 12);
const txt = v => (v == null ? '' : String(v)).trim();
const num = v => { if (v == null || String(v).trim() === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const fecha = v => (/^\d{4}-\d{2}-\d{2}$/.test(txt(v)) ? txt(v) : null);
const fd = f => f.split('-').reverse().join('/');
const pesos = n => '$' + Math.round(n || 0).toLocaleString('es-AR');

const clientes = [], contactos = [], pedidos = [], items = [], interacciones = [], tareas = [], avisos = [];
const codigos = new Set();
const ETAPA_A_MANUAL = { '': 'prospecto', 'Sin contactar': 'prospecto', 'Contactado': 'contactado', 'Interesado': 'negociando', 'Inactivo': 'contactado', 'Compró': 'negociando' };
const PROSP_A_MANUAL = { '': 'prospecto', 'En curso': 'prospecto', 'Sin contactar': 'prospecto', 'Contactado': 'contactado', 'Respondió': 'contactado', 'Interesado': 'negociando', 'Descartado': 'perdido' };
const canalDe = n => /visita/i.test(n) ? 'Visita' : /llam/i.test(n) ? 'Llamado' : /mail/i.test(n) ? 'Mail' : 'WhatsApp';
// Arma las notas: lo que ya decía + una línea por cada dato de la v1 que no tiene columna propia
const notasCon = (base, pares) => [txt(base), ...pares.filter(([, v]) => txt(v)).map(([k, v]) => `${k}: ${txt(v)}`)].filter(Boolean).join('\n');
const historial = (cid, lista) => {
  for (const x of lista || []) {
    if (!fecha(x.f)) continue;
    interacciones.push({ cliente_id: cid, fecha: x.f, canal: x.visita ? 'Visita' : canalDe(txt(x.n) + ' ' + txt(x.canal)), resultado: txt(x.n), usuario: 'v1' });
  }
};
const proxima = (cid, c, extra) => {
  if (fecha(c.fechaProx)) tareas.push({ cliente_id: cid, accion: txt(c.proxAccion) || 'Seguimiento', vence: c.fechaProx, origen: 'manual', usuario: 'v1' });
  else if (txt(c.proxAccion)) extra.push(['Próxima acción (sin fecha)', c.proxAccion]);
};

for (const [id, c] of Object.entries(clientesV1)) {
  const compras = (c.compras || []).filter(p => fecha(p.f));
  const may = compras.filter(p => !p.t || p.t === 'mayorista');
  const noMay = compras.filter(p => p.t && p.t !== 'mayorista');
  // descuento: la v2 guarda 0/5/10/15 general; si en la v1 era por marca o especial, el texto va a las notas
  const dTxt = txt(c.descuento), dNum = Number((dTxt.match(/^(\d+)\s*%?$/) || [])[1]);
  const descuento = [0, 5, 10, 15].includes(dNum) && (!c.aplicaEn || c.aplicaEn === 'General') ? dNum : 0;
  if (dTxt && !descuento) avisos.push(`${c.nombre}: descuento "${dTxt}${c.aplicaEn ? ' en ' + c.aplicaEn : ''}" queda en las notas (no es 5/10/15 general)`);
  let codigo = num(c.codigo);
  if (codigo != null && codigos.has(codigo)) { avisos.push(`${c.nombre}: código ${codigo} repetido, queda sin código`); codigo = null; }
  if (codigo != null) codigos.add(codigo);
  const extra = [
    ['Marcas', c.marcas], ['Qué espera', c.espera], ['Datos', c.datos], ['Facturar a', c.facturar],
    ['Forma de pago', c.pago], ['Cómo compra', c.comoCompra], ['Pendiente', c.pendiente],
    ['Descuento', dTxt && !descuento ? dTxt + (c.aplicaEn && c.aplicaEn !== 'General' ? ' en ' + c.aplicaEn : '') : ''],
    ['Compra cada', num(c.compraCada) ? num(c.compraCada) + ' días' : ''],
    ['Divide el mínimo', c.divideMinimo ? 'sí' : ''],
    ['Campaña', c.volverMay || c.campana === 'Volver a mayorista' ? 'Volver a mayorista' : ''],
    ['Compras no mayoristas', noMay.map(p => `${fd(p.f)} ${p.t} ${pesos(num(p.m))}${txt(p.n) ? ' (' + txt(p.n) + ')' : ''}`).join('; ')],
  ];
  proxima(id, c, extra);
  clientes.push({
    id, razon_social: txt(c.nombre) || id, zona: txt(c.zona),
    estado_manual: may.length ? null : (ETAPA_A_MANUAL[txt(c.etapa)] || 'prospecto'),
    descuento_especial: descuento, notas: notasCon(c.notas, extra), codigo,
    creado: fecha(c.creado) || hoy,
  });
  if (txt(c.tel) || txt(c.apodo)) contactos.push({ cliente_id: id, nombre: txt(c.apodo), rol: 'Principal', telefono: txt(c.tel) });
  may.forEach((p, i) => {
    const pid = 'v1-' + h(`${id}|${p.f}|${p.m}|${i}`);
    const its = (p.items || []).filter(x => x && x.d);
    const unidades = its.reduce((s, x) => s + (num(x.c) || 0), 0);
    pedidos.push({ id: pid, cliente_id: id, numero: txt(p.comp), fecha: p.f, total_con_iva: num(p.m) ?? 0, unidades, origen: 'v1', archivo: p.doc || null });
    if (num(p.m) == null) avisos.push(`${c.nombre}: compra del ${p.f} sin monto, se carga en $0`);
    if (txt(p.n)) interacciones.push({ cliente_id: id, fecha: p.f, canal: 'WhatsApp', resultado: 'Nota de la compra: ' + txt(p.n), usuario: 'v1' });
    for (const x of its) items.push({ pedido_id: pid, codigo: txt(x.cod), concepto: txt(x.d), marca: txt(x.mk), cantidad: num(x.c), precio_unitario: num(x.pu), subtotal: num(x.s) });
  });
  historial(id, c.contactos);
}

// Prospectos de la v1 → clientes en captación. Los que ya figuran como "Cliente" se saltean (ya están en clientes).
const nombres = new Set(clientes.map(c => txt(c.razon_social).toLowerCase()));
for (const p of R.prospectos || []) {
  const etapa = txt(p.etapa);
  if (etapa === 'Cliente') continue;
  if (nombres.has(txt(p.nombre).toLowerCase())) { avisos.push(`Prospecto "${p.nombre}" ya existe como cliente: no se duplica`); continue; }
  const id = 'p1-' + h(txt(p.id) || txt(p.nombre));
  const estado = PROSP_A_MANUAL[etapa] || 'prospecto';
  const ult = (p.contactos || []).map(x => x.f).filter(fecha).sort().at(-1);
  const extra = [['Contacto', p.contacto], ['Ciudad', p.ciudad], ['Tipo', p.tipo], ['Instagram', p.ig], ['Cómo llegó', p.canal], ['Lo refirió', p.refiere]];
  proxima(id, p, extra);
  clientes.push({
    id, razon_social: txt(p.nombre) || 'Prospecto sin nombre', zona: txt(p.zona),
    estado_manual: estado, perdido_el: estado === 'perdido' ? (ult || fecha(p.creado) || hoy) : null,
    motivo_perdido: estado === 'perdido' ? txt(p.motivo) : '',
    descuento_especial: 0, notas: notasCon(p.notas, extra), codigo: null, creado: fecha(p.creado) || hoy,
  });
  if (txt(p.tel) || txt(p.contacto)) contactos.push({ cliente_id: id, nombre: txt(p.contacto), rol: 'Principal', telefono: txt(p.tel) });
  historial(id, p.contactos);
}

const movimientos = (R.movimientos || []).filter(m => m && m.id && fecha(m.f) && clientesV1[m.cid])
  .map(m => ({ id: m.id, f: m.f, cid: m.cid, tipo: txt(m.tipo), monto: num(m.monto) || 0, comp: txt(m.comp), medio: txt(m.medio), obs: txt(m.obs), creado: txt(m.creado) }));
const sinCliente = (R.movimientos || []).length - movimientos.length;
if (sinCliente) avisos.push(`${sinCliente} movimientos sin cliente o sin fecha: no se pasan`);

// ---------- SQL ----------
// Los datos van como JSON dentro de una cadena con delimitador propio, así no hay problemas con comillas ni acentos.
const tag = '$v2_' + h(String(Date.now())) + '$';
const bloque = (tabla, cols, filas) => {
  if (!filas.length) return `-- ${tabla}: sin datos\n`;
  const json = JSON.stringify(filas);
  if (json.includes(tag)) throw new Error('delimitador repetido');
  const def = cols.map(([n, t]) => `${n} ${t}`).join(', ');
  const nombres = cols.map(([n]) => n).join(', ');
  return `insert into public.${tabla} (${nombres})\nselect ${nombres} from jsonb_to_recordset(${tag}${json}${tag}::jsonb) as x(${def});\n`;
};
const out = [];
out.push(`-- Datos de la v1 pasados a la v2 · generado el ${hoy} desde ${archivo.split('/').pop()}`);
out.push('-- Correr en el proyecto NUEVO de Supabase, DESPUÉS de supabase/v2/schema.sql y calculos.sql. Contiene datos de clientes: no subir al repositorio.');
out.push('-- Si se corre de nuevo, primero borra lo que se cargó antes (la v2 recién creada no tiene otra cosa).');
out.push('begin;');
out.push('delete from public.tareas; delete from public.interacciones; delete from public.pedido_items; delete from public.pedidos; delete from public.contactos; delete from public.movimientos; delete from public.clientes;');
out.push(bloque('clientes', [['id', 'text'], ['razon_social', 'text'], ['zona', 'text'], ['estado_manual', 'text'], ['perdido_el', 'date'], ['motivo_perdido', 'text'], ['descuento_especial', 'smallint'], ['notas', 'text'], ['codigo', 'integer'], ['creado', 'timestamptz']],
  clientes.map(c => ({ perdido_el: null, motivo_perdido: '', ...c }))));
out.push(bloque('contactos', [['cliente_id', 'text'], ['nombre', 'text'], ['rol', 'text'], ['telefono', 'text']], contactos));
out.push(bloque('pedidos', [['id', 'text'], ['cliente_id', 'text'], ['numero', 'text'], ['fecha', 'date'], ['total_con_iva', 'numeric'], ['unidades', 'numeric'], ['origen', 'text'], ['archivo', 'text']], pedidos));
out.push(bloque('pedido_items', [['pedido_id', 'text'], ['codigo', 'text'], ['concepto', 'text'], ['marca', 'text'], ['cantidad', 'numeric'], ['precio_unitario', 'numeric'], ['subtotal', 'numeric']], items));
out.push(bloque('interacciones', [['cliente_id', 'text'], ['fecha', 'date'], ['canal', 'text'], ['resultado', 'text'], ['usuario', 'text']], interacciones));
out.push(bloque('tareas', [['cliente_id', 'text'], ['accion', 'text'], ['vence', 'date'], ['origen', 'text'], ['usuario', 'text']], tareas));
out.push(bloque('movimientos', [['id', 'text'], ['f', 'date'], ['cid', 'text'], ['tipo', 'text'], ['monto', 'numeric'], ['comp', 'text'], ['medio', 'text'], ['obs', 'text'], ['creado', 'text']], movimientos));
const cfg = R.config || {};
if (num(cfg.minimo)) out.push(`update public.parametros set valor = ${num(cfg.minimo)} where clave = 'monto_minimo';`);
if (num(cfg.ventana)) out.push(`update public.parametros set valor = ${num(cfg.ventana)} where clave = 'dias_ventana';`);
out.push('commit;');
const resumen = `${clientes.length} clientes · ${contactos.length} contactos · ${pedidos.length} pedidos (${items.length} ítems) · ${interacciones.length} interacciones · ${tareas.length} tareas · ${movimientos.length} movimientos`;
out.push('-- Resumen: ' + resumen);
for (const a of avisos) out.push('-- Aviso: ' + a);
process.stdout.write(out.join('\n') + '\n');
console.error(`${resumen} · ${avisos.length} avisos`);
