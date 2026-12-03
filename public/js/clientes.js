// Pantalla Clientes: lista con filtros por estado y categoría. Tocar un cliente abre su ficha.
import { $, esc, norm, fd, pesos, pill, pillEstado, opciones, tarjeta, vacio, CAPTACION } from './util.js';
import { S } from './base.js';

const GRUPOS = [
  ['todos', 'Todos', () => true],
  ['activo', 'Activos', c => c.estado === 'activo'],
  ['en_riesgo', 'En riesgo', c => c.estado === 'en_riesgo'],
  ['inactivo', 'Inactivos', c => c.estado === 'inactivo'],
  ['captacion', 'En captación', c => CAPTACION.includes(c.estado)],
  ['perdido', 'Perdidos', c => c.estado === 'perdido'],
];
const ORDENES = [
  ['nombre', 'Orden: nombre', (a, b) => a.razon_social.localeCompare(b.razon_social)],
  ['ultima', 'Orden: última compra', (a, b) => (b.ind.ultima_compra || '').localeCompare(a.ind.ultima_compra || '')],
  ['anio', 'Orden: total del año', (a, b) => (b.ind.total_anio || 0) - (a.ind.total_anio || 0)],
  ['tarea', 'Orden: próxima tarea', (a, b) => (a.proxima?.vence || '9999').localeCompare(b.proxima?.vence || '9999')],
];
const F = { q: '', grupo: 'todos', cat: '', orden: 'nombre' };

export function mostrar(main) {
  main.innerHTML = `<div class="filters">
      <input type="search" id="cl-q" autocomplete="off" placeholder="Buscar por nombre, zona, CUIT o código" value="${esc(F.q)}">
      <span class="seg" role="group" aria-label="Estado" id="cl-grupos"></span>
      <select id="cl-cat" aria-label="Categoría">${opciones([['', 'Todas las categorías'], ['A', 'Categoría A'], ['B', 'Categoría B'], ['C', 'Categoría C'], ['-', 'Sin categoría']], F.cat)}</select>
      <select id="cl-orden" aria-label="Orden">${opciones(ORDENES.map(([v, t]) => [v, t]), F.orden)}</select>
    </div><div id="cl-lista"></div>`;
  $('#cl-q').addEventListener('input', e => { F.q = e.target.value; lista(); });
  $('#cl-cat').addEventListener('change', e => { F.cat = e.target.value; lista(); });
  $('#cl-orden').addEventListener('change', e => { F.orden = e.target.value; lista(); });
  $('#cl-grupos').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { F.grupo = b.dataset.g; lista(); } });
  lista();
}

function lista() {
  const q = norm(F.q);
  const base = S.clientes.filter(c => (!F.cat || (F.cat === '-' ? !c.categoria : c.categoria === F.cat))
    && (!q || norm([c.razon_social, c.zona, c.cuit, c.codigo, c.rubro].join(' ')).includes(q)));
  $('#cl-grupos').innerHTML = GRUPOS.map(([g, t, f]) => `<button data-g="${g}" aria-pressed="${F.grupo === g}">${t} (${base.filter(f).length})</button>`).join('');
  const filtro = GRUPOS.find(g => g[0] === F.grupo)[2];
  const L = base.filter(filtro).sort(ORDENES.find(o => o[0] === F.orden)[2]);

  const fila = c => {
    const v = c.ventana, i = c.ind, t = c.proxima;
    return `<tr class="click" data-act="ficha" data-id="${esc(c.id)}">
      <td><b>${esc(c.razon_social)}</b><div class="sub">${esc([c.codigo != null ? 'Cód. ' + c.codigo : '', c.zona].filter(Boolean).join(' · ') || '—')}</div></td>
      <td>${pillEstado(c.estado, S.estados)}</td>
      <td>${c.categoria ? pill(c.categoria, c.categoria === 'A' ? 'ok' : c.categoria === 'B' ? 'info' : '') : '<span class="muted">—</span>'}</td>
      <td class="n">${i.ultima_compra ? fd(i.ultima_compra) + `<div class="sub">hace ${c.dias_sin_comprar} d</div>` : '—'}</td>
      <td class="n">${i.total_anio ? pesos(i.total_anio) : '—'}</td>
      <td>${v ? `${pill('Falta ' + pesos(v.falta), v.dias_quedan <= 7 ? 'warn' : '')}<div class="sub">cierra ${fd(v.cierre)}</div>` : '<span class="muted">—</span>'}</td>
      <td>${t ? `${esc(t.accion)}<div class="sub">${fd(t.vence)}</div>` : '<span class="muted">—</span>'}</td></tr>`;
  };
  $('#cl-lista').innerHTML = tarjeta('Clientes', `<div class="tbl-wrap"><table><thead><tr><th>Cliente</th><th>Estado</th><th>Cat.</th>
      <th style="text-align:right">Última compra</th><th style="text-align:right">Total del año</th><th>Ventana del mínimo</th><th>Próxima tarea</th></tr></thead>
      <tbody>${L.map(fila).join('') || vacio(S.clientes.length ? 'Ningún cliente coincide con estos filtros.' : 'Todavía no hay clientes. Sumá el primero con "+ Cliente".', 7)}</tbody></table></div>`,
    { cuenta: `${L.length} de ${S.clientes.length}`, hint: 'Estado y categoría se calculan solos con las compras' });
}
