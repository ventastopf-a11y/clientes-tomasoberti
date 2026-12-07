// Sección Contabilium (dentro de Parámetros): estado de la carga diaria, carga a mano, historial
// y los clientes de Contabilium que no se cruzaron solos con la cartera (para vincularlos o ignorarlos).
import { $, esc, norm, fd, hoy, pesos, pill, opciones, tarjeta, vacio, aviso, mensajeError } from './util.js';
import { S, sb, q } from './base.js';
import { ui } from './acciones.js';

const FUNCION = 'sincronizar-contabilium';
const DESDE_HISTORIAL = '2025-01-01';
const F = { q: '', todos: false };
let ocupado = false;
let mensaje = ''; // el último resultado sigue a la vista aunque la pantalla se vuelva a dibujar

// Llama a la función del servidor y devuelve su respuesta (o lanza el error que explica)
async function llamar(cuerpo) {
  const { data, error } = await sb.functions.invoke(FUNCION, { body: cuerpo });
  if (error) {
    let detalle = '';
    try { detalle = (await error.context.json()).error; } catch { /* sin detalle */ }
    throw new Error(detalle || (/Failed to send|fetch/i.test(error.message) ? 'La función sincronizar-contabilium no está desplegada en Supabase.' : error.message));
  }
  if (data && data.ok === false) throw new Error(data.error);
  return data;
}

const fechaHora = t => t ? new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

export async function mostrarContabilium(el) {
  const [corridas, sinCruce] = await Promise.all([
    q(sb.from('sincronizaciones').select('*').order('inicio', { ascending: false }).limit(5)),
    q(sb.from('v_contabilium_sin_cruce').select('*').order('total', { ascending: false })),
  ]);
  const u = corridas[0];
  const estado = !u ? '<p class="sub">Todavía no se trajo nada de Contabilium.</p>'
    : `<p style="margin:0">${u.error ? pill('Con error', 'bad') : u.fin ? pill('Bien', 'ok') : pill('En curso', 'warn')}
       Última carga: <b>${fechaHora(u.inicio)}</b> · del ${fd(u.desde)} al ${fd(u.hasta)} · ${u.comprobantes_leidos} comprobantes leídos · ${u.pedidos_nuevos} pedidos nuevos</p>
       ${u.error ? `<p class="sub" style="color:var(--bad)">${esc(u.error)}</p>` : ''}`;
  const libres = S.clientes.filter(c => !c.id_contabilium).sort((a, b) => a.razon_social.localeCompare(b.razon_social));

  el.innerHTML = `${tarjeta('Contabilium', `<div class="card-b" style="display:grid;gap:10px">${estado}
      <div class="d-actions"><button class="btn primary" id="cb-ahora">Traer facturas ahora</button>
        <button class="btn" id="cb-historial">Cargar historial desde ${fd(DESDE_HISTORIAL)}</button>
        <button class="btn ghost" id="cb-prueba">Probar conexión</button></div>
      <div class="sub" id="cb-progreso">${mensaje}</div></div>`,
    { hint: 'Se trae sola todos los días. Solo entran las facturas de clientes de la cartera' })}
    <div id="cb-sin-cruce" style="margin-top:14px"></div>`;

  const progreso = t => { mensaje = t; const z = $('#cb-progreso'); if (z) z.innerHTML = t; };
  const correr = fn => async () => {
    if (ocupado) return;
    ocupado = true;
    for (const b of el.querySelectorAll('.d-actions .btn')) b.disabled = true;
    try { await fn(); } catch (e) { progreso(`<span style="color:var(--bad)">${esc(e.message)}</span>`); aviso(e.message, true); }
    finally { ocupado = false; for (const b of el.querySelectorAll('.d-actions .btn')) b.disabled = false; }
  };
  const resumen = r => `${r.leidos} comprobantes leídos · ${r.pedidos_nuevos} pedidos nuevos · ${r.clientes_vinculados} clientes vinculados solos · ${r.v1_reemplazados} compras de la v1 reemplazadas`;

  $('#cb-ahora').addEventListener('click', correr(async () => {
    progreso('Trayendo facturas de Contabilium…');
    const r = await llamar({});
    progreso(`Listo: ${resumen(r)}.`);
    await ui.refrescar({ tareas: true });
  }));
  $('#cb-historial').addEventListener('click', correr(async () => {
    let desde = DESDE_HISTORIAL;
    const total = { leidos: 0, pedidos_nuevos: 0, clientes_vinculados: 0, v1_reemplazados: 0 };
    for (let vuelta = 0; vuelta < 60; vuelta++) {
      progreso(`Trayendo desde el ${fd(desde)}… (puede tardar varios minutos; no cierres esta pantalla)`);
      const r = await llamar({ desde, hasta: hoy() });
      for (const k of Object.keys(total)) total[k] += r[k] || 0;
      if (r.completo || !r.siguiente) break;
      desde = r.siguiente;
    }
    progreso(`Historial cargado: ${resumen(total)}.`);
    await ui.refrescar({ tareas: true });
  }));
  $('#cb-prueba').addEventListener('click', correr(async () => {
    progreso('Probando…');
    const r = await llamar({ prueba: true });
    progreso(`Conexión bien. Últimos 30 días: ${r.en_esta_pagina} comprobantes en la primera página (${r.paginas} páginas). Tipos: ${esc((r.tipos || []).join(', '))}.
      <details><summary>Campos que devuelve Contabilium</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(r, null, 2))}</pre></details>`);
  }));

  sinCruceLista(sinCruce, libres);
}

function sinCruceLista(L, libres) {
  const zona = $('#cb-sin-cruce');
  const qn = norm(F.q);
  const vis = L.filter(r => !qn || norm(r.razon_social + ' ' + (r.cuit || '')).includes(qn));
  const max = F.todos ? vis.length : 30;
  const fila = r => `<tr data-id="${esc(r.id_cliente_contabilium)}">
      <td><b>${esc(r.razon_social || 'Sin nombre')}</b><div class="sub">${r.cuit ? 'CUIT ' + esc(r.cuit) + ' · ' : ''}Id ${esc(r.id_cliente_contabilium)}</div></td>
      <td class="n">${r.comprobantes}</td><td class="n">${pesos(r.total)}</td><td class="n">${fd(r.ultima_fecha)}</td>
      <td><select class="cb-cliente" aria-label="Cliente de la cartera"><option value="">Elegí el cliente…</option>${opciones(libres.map(c => [c.id, c.razon_social]), r.sugerido_id || '')}</select>
        ${r.sugerido_id ? '<div class="sub">Sugerido por el nombre</div>' : ''}</td>
      <td style="white-space:nowrap"><button class="btn sm primary" data-cb="vincular">Vincular</button> <button class="btn sm ghost" data-cb="ignorar">No es de la cartera</button></td></tr>`;
  zona.innerHTML = tarjeta('Clientes de Contabilium sin vincular', `<div class="card-b"><div class="filters"><input type="search" id="cb-q" placeholder="Buscar por nombre o CUIT" value="${esc(F.q)}" autocomplete="off"></div></div>
    <div class="tbl-wrap"><table><thead><tr><th>En Contabilium</th><th style="text-align:right">Compr.</th><th style="text-align:right">Total</th><th style="text-align:right">Última</th><th>Cliente de la cartera</th><th></th></tr></thead>
    <tbody>${vis.slice(0, max).map(fila).join('') || vacio(L.length ? 'Ninguno coincide con la búsqueda.' : 'Todos los comprobantes traídos son de clientes de la cartera.', 6)}</tbody></table></div>
    ${vis.length > 30 ? `<div class="more"><button class="btn sm ghost" id="cb-mas">${F.todos ? 'Ver menos' : `Ver los ${vis.length}`}</button></div>` : ''}`,
  { cuenta: L.length, hint: 'Sus facturas no entran hasta que los vincules. Si no es cliente mayorista, marcalo y no aparece más' });

  $('#cb-q').addEventListener('input', e => { F.q = e.target.value; sinCruceLista(L, libres); const i = $('#cb-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); });
  const mas = $('#cb-mas'); if (mas) mas.addEventListener('click', () => { F.todos = !F.todos; sinCruceLista(L, libres); });
  zona.querySelector('tbody').addEventListener('click', async e => {
    const b = e.target.closest('[data-cb]'); if (!b) return;
    const tr = b.closest('tr'), id = tr.dataset.id;
    try {
      if (b.dataset.cb === 'vincular') {
        const cliente = tr.querySelector('.cb-cliente').value;
        if (!cliente) { aviso('Elegí a qué cliente de la cartera corresponde.', true); return; }
        b.disabled = true;
        const [r] = await q(sb.rpc('vincular_contabilium', { p_id_contabilium: id, p_cliente_id: cliente }));
        aviso(`Vinculado: ${r.pedidos_nuevos} pedidos pasados a la ficha`);
      } else {
        if (!b.dataset.confirmar) { b.dataset.confirmar = '1'; b.textContent = '¿Seguro? Tocá de nuevo'; b.classList.add('danger'); return; }
        await q(sb.rpc('ignorar_contabilium', { p_id_contabilium: id }));
        aviso('Listo: no se van a cargar sus comprobantes');
      }
      await ui.refrescar({ tareas: true });
    } catch (err) { b.disabled = false; aviso(mensajeError(err).replace(/^No se pudo guardar: /, ''), true); }
  });
}
