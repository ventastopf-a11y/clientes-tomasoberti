// Pantalla Parámetros: los números del negocio (tabla `parametros`) y la acción y plazo de cada estado (tabla `estados`).
import { $, esc, aviso, mensajeError, tarjeta } from './util.js';
import { sb, q, cargarConfiguracion } from './base.js';
import { ui } from './acciones.js';
import { mostrarContabilium } from './contabilium.js';

// cómo se muestra cada parámetro (la descripción larga viene de la base)
const NOMBRES = {
  monto_minimo: ['Mínimo mayorista', '$ con IVA'], dias_ventana: ['Días de la ventana', 'días'],
  dias_aviso_ventana: ['Aviso antes del cierre', 'días'], dias_riesgo: ['Pasa a En riesgo después de', 'días sin comprar'],
  dias_inactivo: ['Pasa a Inactivo después de', 'días sin comprar'], corte_a: ['Categoría A', '% de clientes'], corte_b: ['Categorías A + B', '% de clientes'],
};

export async function mostrar(main) {
  const [ps, es] = await Promise.all([q(sb.from('parametros').select('*').order('clave')), q(sb.from('estados').select('*').order('orden'))]);
  const orden = Object.keys(NOMBRES);
  ps.sort((a, b) => (orden.indexOf(a.clave) + 1 || 99) - (orden.indexOf(b.clave) + 1 || 99));
  const filaP = p => { const [n, u] = NOMBRES[p.clave] || [p.clave, '']; return `<div class="param-row"><label for="p-${esc(p.clave)}"><b>${esc(n)}</b> <span class="sub">${esc(u)}</span><div class="sub">${esc(p.descripcion)}</div></label>
    <input id="p-${esc(p.clave)}" name="${esc(p.clave)}" type="number" step="any" min="0" required value="${esc(p.valor)}"></div>`; };
  const filaE = e => `<div class="estado-row"><b>${esc(e.nombre)}</b>
    <input name="accion:${esc(e.estado)}" required value="${esc(e.accion_sugerida)}" aria-label="Acción sugerida para ${esc(e.nombre)}">
    <input name="plazo:${esc(e.estado)}" type="number" min="1" step="1" required value="${esc(e.plazo_dias)}" aria-label="Plazo en días para ${esc(e.nombre)}"></div>`;
  main.innerHTML = `<form id="f-param" class="grid2">
      ${tarjeta('Números del negocio', `<div class="card-b">${ps.map(filaP).join('')}</div>`, { hint: 'Todo el sistema los lee de acá' })}
      ${tarjeta('Acción por estado', `<div class="card-b"><div class="estado-row sub"><span>Estado</span><span>Acción sugerida</span><span>Plazo (días)</span></div>${es.map(filaE).join('')}</div>`,
        { hint: 'La tarea automática usa esta acción y vence a los días del plazo' })}
      <div class="form-actions"><button class="btn primary">Guardar cambios</button></div></form>
    <div id="cb-zona"></div>`;
  mostrarContabilium($('#cb-zona')).catch(e => {
    $('#cb-zona').innerHTML = `<div class="card"><div class="empty">No se pudo leer la sección de Contabilium: ${esc(e.message)}. ¿Se corrió supabase/v2/contabilium.sql?</div></div>`;
  });
  $('#f-param').addEventListener('submit', async ev => {
    ev.preventDefault();
    const f = ev.target, btn = f.querySelector('button.primary');
    const val = n => f.elements[n].value.trim();
    const cambiosP = ps.filter(p => Number(val(p.clave)) !== Number(p.valor)).map(p => ({ clave: p.clave, valor: Number(val(p.clave)) }));
    const cambiosE = es.filter(e => val('accion:' + e.estado) !== e.accion_sugerida || Number(val('plazo:' + e.estado)) !== e.plazo_dias)
      .map(e => ({ estado: e.estado, accion_sugerida: val('accion:' + e.estado), plazo_dias: Number(val('plazo:' + e.estado)) }));
    const nuevo = k => Number(val(k));
    if (nuevo('dias_inactivo') <= nuevo('dias_riesgo')) { aviso('Los días para Inactivo tienen que ser más que los de En riesgo.', true); return; }
    if (nuevo('corte_b') < nuevo('corte_a') || nuevo('corte_b') > 100) { aviso('El corte de A + B tiene que estar entre el de A y 100.', true); return; }
    if (!cambiosP.length && !cambiosE.length) { aviso('No hay cambios para guardar.'); return; }
    btn.disabled = true;
    try {
      for (const p of cambiosP) await q(sb.from('parametros').update({ valor: p.valor }).eq('clave', p.clave));
      for (const e of cambiosE) await q(sb.from('estados').update({ accion_sugerida: e.accion_sugerida, plazo_dias: e.plazo_dias }).eq('estado', e.estado));
      await cargarConfiguracion();
      aviso('Parámetros guardados');
      await ui.refrescar({ tareas: true });
    } catch (e) { aviso(mensajeError(e), true); }
    finally { btn.disabled = false; }
  });
}
