// Pantalla Cuentas corrientes (igual que en la v1): saldo de cada cliente y días sin pagar.
import { $, esc, norm, fd, hoy, diasEntre, pesos2, pill, opciones, kpi, tarjeta, vacio } from './util.js';
import { S } from './base.js';
import { cargarMovs } from './movimientos.js';

const F = { q: '', ver: 'deuda', orden: 'saldo' };
// días sin entregar: 30 a 60 en amarillo, más de 60 en rojo
const atraso = d => d == null || d < 30 ? '' : d <= 60 ? 'warn' : 'bad';
const saldoTxt = (s, dias) => Math.abs(s) < 0.005 ? pill('Sin saldo')
  : s > 0 ? `<b class="mono" style="color:${atraso(dias) ? `var(--${atraso(dias)})` : 'var(--fg)'}">${pesos2(s)}</b>`
  : `<b class="mono" style="color:var(--ok)">${pesos2(-s)} a favor</b>`;

// Una fila por cliente con código de cuenta corriente o con movimientos
function armar(movs) {
  const por = new Map();
  for (const m of movs) {
    const r = por.get(m.cid) || { saldo: 0, n: 0, ultPago: null, primero: null };
    r.saldo += Number(m.monto); r.n++;
    if (m.tipo === 'Entrega' && (!r.ultPago || m.f > r.ultPago)) r.ultPago = m.f;
    if (!r.primero || m.f < r.primero) r.primero = m.f;
    por.set(m.cid, r);
  }
  const h = hoy();
  return S.clientes.filter(c => c.codigo != null || por.has(c.id)).map(c => {
    const r = por.get(c.id) || { saldo: 0, n: 0, ultPago: null, primero: null };
    // sin ninguna entrega, cuenta desde el primer movimiento
    const desde = r.ultPago || r.primero;
    return { c, ...r, saldo: Math.round(r.saldo * 100) / 100, diasPago: desde ? diasEntre(desde, h) : null };
  });
}

export async function mostrar(main) {
  const movs = await cargarMovs();
  const R = armar(movs);
  main.innerHTML = `<div class="filters">
      <input type="search" id="cc-q" autocomplete="off" placeholder="Buscar por nombre o código" value="${esc(F.q)}">
      <span class="seg" role="group" aria-label="Mostrar" id="cc-ver">${[['deuda', 'Con deuda'], ['favor', 'A favor'], ['todos', 'Todos']].map(([v, t]) => `<button data-v="${v}" aria-pressed="${F.ver === v}">${t}</button>`).join('')}</span>
      <select id="cc-orden" aria-label="Orden">${opciones([['saldo', 'Orden: mayor saldo'], ['codigo', 'Orden: código'], ['nombre', 'Orden: nombre'], ['pago', 'Orden: más días sin pagar']], F.orden)}</select>
      ${S.puedeMov ? '<button class="btn primary" data-act="mov-nuevo" data-tipo="Entrega">+ Pago</button><button class="btn" data-act="mov-nuevo" data-tipo="Deuda">+ Venta a cuenta</button>' : '<span class="sub">Solo lectura: los pagos los carga la persona habilitada</span>'}
    </div><div id="cc-lista"></div>`;
  $('#cc-q').addEventListener('input', e => { F.q = e.target.value; lista(R, movs); });
  $('#cc-orden').addEventListener('change', e => { F.orden = e.target.value; lista(R, movs); });
  $('#cc-ver').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    F.ver = b.dataset.v;
    for (const x of $('#cc-ver').children) x.setAttribute('aria-pressed', String(x === b));
    lista(R, movs);
  });
  lista(R, movs);
}

function lista(R, movs) {
  const q = norm(F.q);
  const deben = R.filter(r => r.saldo > 0.005), favor = R.filter(r => r.saldo < -0.005);
  const mes = hoy().slice(0, 7);
  const cobrado = movs.filter(m => m.tipo === 'Entrega' && String(m.f).startsWith(mes)).reduce((s, m) => s - Number(m.monto), 0);
  const nn = v => v == null ? -1 : v;
  const L = R.filter(r => (F.ver === 'deuda' ? r.saldo > 0.005 : F.ver === 'favor' ? r.saldo < -0.005 : true)
    && (!q || norm(r.c.razon_social + ' ' + (r.c.codigo ?? '')).includes(q)));
  L.sort(F.orden === 'codigo' ? (a, b) => (a.c.codigo ?? 1e9) - (b.c.codigo ?? 1e9)
    : F.orden === 'nombre' ? (a, b) => a.c.razon_social.localeCompare(b.c.razon_social)
    : F.orden === 'pago' ? (a, b) => nn(b.diasPago) - nn(a.diasPago) || b.saldo - a.saldo
    : (a, b) => b.saldo - a.saldo);
  const fila = r => `<tr class="click" data-act="mov-ver" data-cid="${esc(r.c.id)}" title="Ver sus movimientos">
    <td class="n">${r.c.codigo ?? '—'}</td><td><b>${esc(r.c.razon_social)}</b><div class="sub">${esc(r.c.zona || '')}</div></td>
    <td class="n">${saldoTxt(r.saldo, r.diasPago)}</td><td>${r.c.descuento_especial ? r.c.descuento_especial + '%' : '—'}</td>
    <td class="n">${r.ultPago ? fd(r.ultPago) : '—'}</td>
    <td class="n">${r.saldo > 0.005 && r.diasPago != null ? (atraso(r.diasPago) ? pill(r.diasPago + ' d', atraso(r.diasPago)) : r.diasPago + ' d') : '—'}</td>
    <td class="n">${r.n}</td>
    <td>${S.puedeMov ? `<button class="btn sm" data-act="mov-nuevo" data-tipo="Entrega" data-cid="${esc(r.c.id)}">+ Pago</button>` : ''}</td></tr>`;
  $('#cc-lista').innerHTML = `<div class="kpis">${kpi('Total adeudado', pesos2(deben.reduce((s, r) => s + r.saldo, 0)), `${deben.length} clientes deben`)}${kpi('Saldos a favor', pesos2(-favor.reduce((s, r) => s + r.saldo, 0)), `${favor.length} clientes`)}${kpi('Cobrado este mes', pesos2(cobrado), 'Entregas cargadas')}${kpi('Clientes a cuenta', R.length)}</div>
    <div style="margin-top:14px">${tarjeta('Cuentas corrientes', `<div class="tbl-wrap"><table><thead><tr><th style="text-align:right">Cód.</th><th>Cliente</th><th style="text-align:right">Saldo</th><th>Dto.</th><th style="text-align:right">Último pago</th><th style="text-align:right">Sin pagar</th><th style="text-align:right">Movs.</th><th></th></tr></thead>
      <tbody>${L.map(fila).join('') || vacio(R.length ? 'Ningún cliente coincide con este filtro.' : 'Todavía no hay clientes con cuenta corriente.', 8)}</tbody></table></div>`,
    { cuenta: `${L.length} de ${R.length}`, hint: 'Días sin entregar: 30 a 60 en amarillo, más de 60 en rojo. Tocá un cliente para ver sus movimientos' })}</div>`;
}
