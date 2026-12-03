// Pantalla Hoy: tareas vencidas y del día, y ventanas del mínimo por vencer.
import { $, esc, fd, hoy, diasEntre, pesos, pill, pillEstado, kpi, tarjeta, vacio } from './util.js';
import { S, sb, q, param } from './base.js';

const ORIGEN = { estado: ['Por estado', 'info'], ventana: ['Mínimo', 'warn'], manual: ['Manual', ''] };

export async function mostrar(main) {
  const h = hoy();
  const tareas = await q(sb.from('tareas').select('*').eq('hecha', false).lte('vence', h).order('vence').order('creado'));
  const aviso = param('dias_aviso_ventana');
  const ventanas = S.clientes.filter(c => c.ventana && c.ventana.dias_quedan != null && c.ventana.dias_quedan <= aviso)
    .sort((a, b) => a.ventana.dias_quedan - b.ventana.dias_quedan);
  const vencidas = tareas.filter(t => t.vence < h).length;

  const cnt = $('#cnt-hoy');
  cnt.hidden = !tareas.length; cnt.textContent = tareas.length;

  const fila = t => {
    const c = S.porId.get(t.cliente_id);
    const atraso = diasEntre(t.vence, h);
    const [oTxt, oCls] = ORIGEN[t.origen] || ['', ''];
    return `<li class="tarea">
      <div><button class="nm" data-act="ficha" data-id="${esc(t.cliente_id)}">${esc(c ? c.razon_social : 'Cliente borrado')}</button>
        ${c ? pillEstado(c.estado, S.estados) : ''} ${pill(oTxt, oCls)}
        <div>${esc(t.accion)}</div>
        <div class="sub">${atraso > 0 ? `<span class="vencida">Vencida hace ${atraso} ${atraso === 1 ? 'día' : 'días'}</span> · ${fd(t.vence)}` : 'Vence hoy'}</div></div>
      <div class="acc"><button class="btn sm primary" data-act="contacto-nuevo" data-cid="${esc(t.cliente_id)}" data-tarea="${esc(t.id)}">Registrar contacto</button>
        <button class="btn sm" data-act="tarea-hecha" data-id="${esc(t.id)}">Hecha</button></div></li>`;
  };
  const filaVentana = c => {
    const v = c.ventana;
    return `<tr class="click" data-act="ficha" data-id="${esc(c.id)}"><td><b>${esc(c.razon_social)}</b><div class="sub">${esc(c.zona || '')}</div></td>
      <td class="n">${pesos(v.suma)}</td><td class="n"><b>${pesos(v.falta)}</b></td>
      <td class="n">${fd(v.cierre)}</td><td class="n">${v.dias_quedan === 0 ? pill('Cierra hoy', 'bad') : pill(v.dias_quedan + ' d', v.dias_quedan <= 3 ? 'bad' : 'warn')}</td></tr>`;
  };

  main.innerHTML = `<div class="kpis">
      ${kpi('Tareas para hoy', tareas.length, vencidas ? `${vencidas} vencidas` : 'Al día')}
      ${kpi('Ventanas por vencer', ventanas.length, `Cierran en ${aviso} días o menos`)}
      ${kpi('Clientes activos', S.clientes.filter(c => c.estado === 'activo').length, `${S.clientes.filter(c => c.estado === 'en_riesgo').length} en riesgo`)}
    </div>
    ${tarjeta('Tareas', tareas.length ? `<div class="card-b"><ul class="lista-tareas">${tareas.map(fila).join('')}</ul></div>` : vacio('No hay tareas vencidas ni para hoy.'),
      { cuenta: tareas.length, hint: 'Vencidas y del día. Las de estado y mínimo las crea el sistema' })}
    ${tarjeta('Ventanas del mínimo por vencer', `<div class="tbl-wrap"><table><thead><tr><th>Cliente</th><th style="text-align:right">Lleva</th><th style="text-align:right">Falta</th><th style="text-align:right">Cierra</th><th style="text-align:right">Quedan</th></tr></thead>
      <tbody>${ventanas.map(filaVentana).join('') || vacio('Ninguna ventana abierta está por vencer.', 5)}</tbody></table></div>`,
      { cuenta: ventanas.length, hint: `Mínimo ${pesos(param('monto_minimo'))} con IVA en ${param('dias_ventana')} días` })}`;
}
