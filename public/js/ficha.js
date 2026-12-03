// Ficha del cliente (panel lateral): datos, contactos, pedidos, ventanas, interacciones, tareas e indicadores.
import { $, esc, fd, hoy, pesos, pesos2, porc, numero, pill, pillEstado, tarjeta, vacio, telLink, CAPTACION } from './util.js';
import { S, sb, q, param } from './base.js';
import { registrar } from './acciones.js';

let abierta = null;
export const fichaAbierta = () => abierta;
export function cerrarFicha() { abierta = null; $('#drawer').hidden = true; $('#scrim').hidden = true; }
export async function abrirFicha(id) {
  abierta = id;
  $('#drawer-in').innerHTML = '<div class="card"><div class="empty">Cargando…</div></div>';
  $('#drawer').hidden = false; $('#scrim').hidden = false;
  await redibujarFicha();
  $('#drawer').scrollTop = 0;
}
registrar({ 'ficha': d => abrirFicha(d.id), 'cerrar-ficha': cerrarFicha });

const VENT_CLS = { cumplida: ['Cumplida', 'ok'], abierta: ['Abierta', 'warn'], no_cumplida: ['No cumplida', ''] };
const ORIGEN_PED = { v1: ['Cargado en la v1', ''], manual: ['Carga manual', 'info'], contabilium: ['Contabilium', 'ok'] };
const varTxt = v => v == null ? '<span class="muted">—</span>' : `<span class="${v > 0 ? 'var-up' : v < 0 ? 'var-down' : ''}">${porc(v)}</span>`;

export async function redibujarFicha() {
  const id = abierta;
  const c = S.porId.get(id);
  if (!c) { cerrarFicha(); return; }
  const [contactos, pedidos, ventanas, inter, tareas, comp, movs] = await Promise.all([
    q(sb.from('contactos').select('*').eq('cliente_id', id).order('creado')),
    q(sb.from('pedidos').select('*, pedido_items(*)').eq('cliente_id', id).order('fecha', { ascending: false })),
    q(sb.from('v_ventanas').select('*').eq('cliente_id', id).order('nro', { ascending: false })),
    q(sb.from('interacciones').select('*').eq('cliente_id', id).order('fecha', { ascending: false }).order('creado', { ascending: false })),
    q(sb.from('tareas').select('*').eq('cliente_id', id).order('hecha').order('vence', { ascending: false }).limit(30)),
    q(sb.from('v_comparacion_anual').select('*').eq('cliente_id', id)),
    S.puedeMov || c.saldo != null ? q(sb.from('movimientos').select('*').eq('cid', id).order('f', { ascending: false }).limit(6)) : [],
  ]);
  if (abierta !== id) return; // se abrió otra ficha mientras cargaba
  const i = c.ind, v = c.ventana, cmp = comp[0];
  const pend = tareas.filter(t => !t.hecha).sort((a, b) => a.vence.localeCompare(b.vence));
  const hechas = tareas.filter(t => t.hecha).slice(0, 5);
  const minimo = param('monto_minimo');

  const cabecera = `<div class="d-head"><div class="d-top"><div><h2>${esc(c.razon_social)}</h2>
      <div class="chips">${pillEstado(c.estado, S.estados)} ${c.categoria ? pill('Categoría ' + c.categoria, 'info') : ''} ${c.descuento_especial ? pill(c.descuento_especial + '% de descuento') : ''}</div></div>
      <button class="btn ghost" data-act="cerrar-ficha" aria-label="Cerrar">✕</button></div>
    <div class="d-actions"><button class="btn sm primary" data-act="contacto-nuevo" data-cid="${esc(id)}">Registrar contacto</button>
      <button class="btn sm" data-act="tarea-nueva" data-cid="${esc(id)}">+ Tarea</button>
      <button class="btn sm" data-act="pedido-nuevo" data-cid="${esc(id)}">+ Pedido</button>
      <button class="btn sm" data-act="cliente-editar" data-id="${esc(id)}">Editar datos y estado</button></div></div>`;

  const minTxt = CAPTACION.includes(c.estado)
    ? `<div class="banner" style="margin:0">Para el alta, el primer pedido tiene que llegar por sí solo a ${pesos(minimo)} con IVA.</div>`
    : v ? `<div class="banner" style="margin:0">Ventana abierta: lleva ${pesos(v.suma)} y le faltan <b>${pesos(v.falta)}</b>. Cierra el ${fd(v.cierre)} (${v.dias_quedan === 0 ? 'hoy' : `quedan ${v.dias_quedan} días`}).</div>` : '';

  const indicadores = `<div class="facts">
      <div><span>Última compra</span><b>${fd(i.ultima_compra)}</b></div>
      <div><span>Días sin comprar</span><b>${c.dias_sin_comprar ?? '—'}</b></div>
      <div><span>Total del año</span><b>${pesos(i.total_anio)}</b></div>
      <div><span>Pedidos del año</span><b>${i.pedidos_anio ?? 0}</b></div>
      <div><span>Ticket promedio</span><b>${pesos(i.ticket_promedio)}</b></div>
      <div><span>Días entre compras</span><b>${i.dias_entre_compras ?? '—'}</b></div>
      <div><span>Unidades del año</span><b>${numero(i.unidades_anio)}</b></div>
      <div><span>Últimos 12 meses</span><b>${pesos(i.total_12m)}</b></div></div>
    ${cmp ? `<div class="sub" style="margin-top:8px">Contra el mismo período de ${Number(cmp.desde_ant.slice(0, 4))} (hasta el ${fd(cmp.hasta_ant)}):
      monto ${pesos(cmp.monto_anterior)} → ${pesos(cmp.monto_actual)} ${varTxt(cmp.var_monto)} · pedidos ${cmp.pedidos_anterior} → ${cmp.pedidos_actual} ${varTxt(cmp.var_pedidos)} · unidades ${numero(cmp.unidades_anterior)} → ${numero(cmp.unidades_actual)} ${varTxt(cmp.var_unidades)}</div>` : ''}`;

  const filaTarea = t => `<li class="tarea"><div>${esc(t.accion)}<div class="sub">${t.hecha
      ? `Hecha el ${fd(t.hecha_el)}${t.usuario ? ' · ' + esc(t.usuario) : ''}`
      : `${t.vence < hoy() ? '<span class="vencida">Vencida</span> · ' : ''}Vence ${fd(t.vence)} · ${t.origen === 'manual' ? 'manual' : t.origen === 'ventana' ? 'mínimo' : 'por estado'}`}</div></div>
    <div class="acc">${t.hecha ? '' : `<button class="btn sm" data-act="tarea-hecha" data-id="${esc(t.id)}">Hecha</button>`}</div></li>`;

  const filaInter = x => `<li><span class="mono">${fd(x.fecha)}</span><span>${pill(x.canal)} ${esc(x.resultado)}${x.notas ? `<div class="sub">${esc(x.notas)}</div>` : ''}</span>
    <span class="sub">${esc(x.usuario || '')}</span><button class="x" data-act="interaccion-borrar" data-id="${esc(x.id)}" title="Borrar">✕</button></li>`;

  const filaPedido = p => {
    const [oTxt, oCls] = ORIGEN_PED[p.origen] || ['', ''];
    const its = p.pedido_items || [];
    return `<li><span class="mono">${fd(p.fecha)}</span><span>${esc(p.tipo_fc)}${p.numero ? ' ' + esc(p.numero) : ''} ${pill(oTxt, oCls)}
      ${p.unidades ? `<span class="sub">· ${numero(p.unidades)} u.</span>` : ''}
      ${p.archivo ? `<button class="btn sm ghost" data-act="archivo-abrir" data-nombre="${esc(p.archivo)}">Ver comprobante</button>` : ''}
      ${its.length ? `<details><summary class="sub">${its.length} artículos</summary><table class="items"><tbody>${its.map(x => `<tr><td>${esc(x.concepto)}</td><td class="n">${numero(x.cantidad)}</td><td class="n">${pesos(x.subtotal)}</td></tr>`).join('')}</tbody></table></details>` : ''}</span>
      <b class="mono">${pesos(p.total_con_iva)}</b>
      ${p.origen === 'contabilium' ? '<span></span>' : `<button class="x" data-act="pedido-borrar" data-id="${esc(p.id)}" title="Borrar pedido">✕</button>`}</li>`;
  };

  const filaVentana = w => { const [t, cls] = VENT_CLS[w.estado] || [w.estado, '']; return `<li><span class="mono">${fd(w.inicio)}</span><span>al ${fd(w.cierre)} · ${w.pedidos} ${w.pedidos === 1 ? 'pedido' : 'pedidos'} ${pill(t, cls)}</span><b class="mono">${pesos(w.suma)}</b><span></span></li>`; };

  const personas = contactos.map(p => `<li><span><b>${esc(p.nombre || 'Sin nombre')}</b>${p.rol ? ` <span class="sub">${esc(p.rol)}</span>` : ''}
      <div class="sub">${esc([p.telefono, p.email].filter(Boolean).join(' · ') || 'Sin teléfono ni mail')}</div></span>
      <span>${telLink(p.telefono)} <button class="btn sm ghost" data-act="persona-borrar" data-id="${esc(p.id)}" title="Borrar">✕</button></span></li>`).join('');

  const datos = `<div class="facts">
      <div><span>CUIT</span><b>${esc(c.cuit || '—')}</b></div><div><span>Zona</span><b>${esc(c.zona || '—')}</b></div>
      <div><span>Rubro</span><b>${esc(c.rubro || '—')}</b></div><div><span>Vendedor</span><b>${esc(c.vendedor || '—')}</b></div>
      <div><span>Código cta. cte.</span><b>${c.codigo ?? '—'}</b></div><div><span>Alta</span><b>${fd(c.creado)}</b></div></div>
    ${c.estado === 'perdido' ? `<p class="sub">Perdido desde el ${fd(c.perdido_el)}${c.motivo_perdido ? ': ' + esc(c.motivo_perdido) : ''}</p>` : ''}
    ${c.notas ? `<p style="white-space:pre-wrap;margin:10px 0 0">${esc(c.notas)}</p>` : ''}`;

  const cuenta = c.saldo != null || S.puedeMov ? tarjeta('Cuenta corriente', `<div class="card-b"><div class="facts"><div><span>Saldo</span><b>${c.saldo == null ? 'Sin movimientos' : pesos2(c.saldo)}</b></div><div><span>Último pago</span><b>${fd(c.ultimo_pago)}</b></div></div>
      ${movs.length ? `<ul class="hist" style="margin-top:8px">${movs.map(m => `<li><span class="mono">${fd(m.f)}</span><span>${esc(m.tipo)} ${esc([m.comp, m.medio, m.obs].filter(Boolean).join(' · '))}</span><b class="mono">${pesos2(m.monto)}</b><span></span></li>`).join('')}</ul>` : ''}</div>`,
    { acciones: `<span class="chips">${S.puedeMov ? `<button class="btn sm" data-act="mov-nuevo" data-tipo="Entrega" data-cid="${esc(id)}">+ Pago</button>` : ''}<button class="btn sm ghost" data-act="mov-ver" data-cid="${esc(id)}">Ver movimientos</button></span>` }) : '';

  $('#drawer-in').innerHTML = `${cabecera}${minTxt}
    ${tarjeta('Tareas', pend.length || hechas.length ? `<div class="card-b"><ul class="lista-tareas">${pend.map(filaTarea).join('')}${hechas.map(filaTarea).join('')}</ul></div>` : vacio('Sin tareas.'), { cuenta: pend.length + ' pendientes' })}
    ${tarjeta('Indicadores', `<div class="card-b">${indicadores}</div>`)}
    ${tarjeta('Pedidos', pedidos.length ? `<div class="card-b"><ul class="hist">${pedidos.map(filaPedido).join('')}</ul></div>` : vacio('Todavía no tiene pedidos.'), { cuenta: pedidos.length })}
    ${tarjeta('Ventanas del mínimo', ventanas.length ? `<div class="card-b"><ul class="hist">${ventanas.map(filaVentana).join('')}</ul></div>` : vacio('Sin ventanas: se abren con cada pedido.'), { hint: `${pesos(minimo)} en ${param('dias_ventana')} días` })}
    ${tarjeta('Interacciones', inter.length ? `<div class="card-b"><ul class="hist">${inter.map(filaInter).join('')}</ul></div>` : vacio('Sin interacciones registradas.'), { cuenta: inter.length })}
    ${tarjeta('Personas de contacto', `<div class="card-b"><ul class="lista-simple">${personas || '<li class="sub">Sin contactos cargados.</li>'}</ul></div>`, { acciones: `<button class="btn sm" data-act="persona-nueva" data-cid="${esc(id)}">+ Persona</button>` })}
    ${tarjeta('Datos', `<div class="card-b">${datos}</div>`)}
    ${cuenta}`;
}
