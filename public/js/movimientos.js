// Pantalla Movimientos de cuenta corriente (igual que en la v1) y el formulario para cargar pagos y ventas a cuenta.
import { $, esc, norm, fd, hoy, pesos2, pill, opciones, kpi, tarjeta, vacio, aviso, abrirModal, botonesForm, campo, selector } from './util.js';
import { S, sb, q, todo } from './base.js';
import { registrar, ui } from './acciones.js';

export const TIPOS = ['Deuda', 'Entrega', 'Ajuste'];
export const MOV_CLS = { Deuda: 'bad', Entrega: 'ok', Ajuste: 'info', 'Saldo inicial': '' };
const MEDIOS = ['', 'Efectivo', 'Transferencia', 'Cheque', 'Otro'];
const DESDE = '2026-06-01'; // los anteriores suman al saldo pero no se muestran salvo que se pida
const SOLO = 'Los movimientos solo los puede cargar o modificar la persona habilitada.';
export const movOrden = (a, b) => (a.f < b.f ? 1 : a.f > b.f ? -1 : String(b.creado || '').localeCompare(String(a.creado || '')));
export const etiquetaCC = c => (c.codigo != null ? c.codigo + ' · ' : '') + c.razon_social;
export const cargarMovs = () => todo(() => sb.from('movimientos').select('*').order('id'));

const F = { q: '', tipo: '', desde: '', hasta: '', viejos: false, todos: false };

export async function mostrar(main, opciones_ = {}) {
  if (opciones_.q != null) Object.assign(F, { q: opciones_.q, tipo: '', desde: '', hasta: '' });
  const movs = await cargarMovs();
  main.innerHTML = `<div class="filters">
      <input type="search" id="mv-q" autocomplete="off" placeholder="Buscar por cliente, código, comprobante u observación" value="${esc(F.q)}">
      <select id="mv-tipo" aria-label="Tipo"><option value="">Todos los tipos</option>${opciones([...TIPOS, 'Saldo inicial'], F.tipo)}</select>
      <label class="sub">Desde <input type="date" id="mv-desde" value="${esc(F.desde)}"></label><label class="sub">Hasta <input type="date" id="mv-hasta" value="${esc(F.hasta)}"></label>
      <label class="sub"><input type="checkbox" id="mv-viejos"${F.viejos ? ' checked' : ''}> Ver anteriores a 06/26</label>
      ${S.puedeMov ? '<button class="btn primary" data-act="mov-nuevo" data-tipo="Entrega">+ Pago</button><button class="btn" data-act="mov-nuevo" data-tipo="Deuda">+ Venta a cuenta</button>' : '<span class="sub">Solo lectura</span>'}
    </div><div id="mv-lista"></div>`;
  const al = (id, ev, fn) => $(id).addEventListener(ev, e => { fn(e.target); lista(movs); });
  al('#mv-q', 'input', t => { F.q = t.value; });
  al('#mv-tipo', 'change', t => { F.tipo = t.value; });
  al('#mv-desde', 'change', t => { F.desde = t.value; });
  al('#mv-hasta', 'change', t => { F.hasta = t.value; });
  al('#mv-viejos', 'change', t => { F.viejos = t.checked; });
  lista(movs);
}

function lista(movs) {
  const q = norm(F.q);
  const L = movs.filter(m => {
    if (!F.viejos && m.f < DESDE) return false;
    if (F.tipo && m.tipo !== F.tipo) return false;
    if (F.desde && m.f < F.desde) return false;
    if (F.hasta && m.f > F.hasta) return false;
    if (q) { const c = S.porId.get(m.cid); if (!norm([c && c.razon_social, c && c.codigo, m.comp, m.obs, m.medio].join(' ')).includes(q)) return false; }
    return true;
  }).sort(movOrden);
  const suma = t => L.filter(m => m.tipo === t).reduce((s, m) => s + Number(m.monto), 0);
  const max = F.todos ? L.length : 200;
  const fila = m => {
    const c = S.porId.get(m.cid);
    return `<tr><td class="n">${fd(m.f)}</td><td class="n">${c && c.codigo != null ? c.codigo : '—'}</td>
      <td><button class="nm" data-act="ficha" data-id="${esc(m.cid)}">${esc(c ? c.razon_social : 'Cliente borrado')}</button></td>
      <td>${esc(m.comp)}</td><td>${pill(m.tipo, MOV_CLS[m.tipo] || '')}</td><td class="n">${pesos2(Number(m.monto))}</td><td>${esc(m.medio)}</td>
      <td>${S.puedeMov ? `<input class="obs-in" data-id="${esc(m.id)}" value="${esc(m.obs)}" placeholder="Agregar…" aria-label="Observaciones" title="Enter guarda, Esc cancela">` : esc(m.obs)}</td>
      <td>${S.puedeMov ? `<button class="btn sm ghost" data-act="mov-borrar" data-id="${esc(m.id)}" aria-label="Borrar movimiento">✕</button>` : ''}</td></tr>`;
  };
  $('#mv-lista').innerHTML = `<div class="kpis">${kpi('Ventas a cuenta', pesos2(suma('Deuda')))}${kpi('Entregas', pesos2(-suma('Entrega')))}${kpi('Ajustes', pesos2(suma('Ajuste')))}${kpi('Saldo del período', pesos2(L.reduce((s, m) => s + Number(m.monto), 0)))}</div>
    <div style="margin-top:14px">${tarjeta('Movimientos', `<div class="tbl-wrap"><table><thead><tr><th style="text-align:right">Fecha</th><th style="text-align:right">Cód.</th><th>Cliente</th><th>Fact. o NV</th><th>Tipo</th><th style="text-align:right">Monto</th><th>Medio</th><th>Observaciones</th><th></th></tr></thead>
      <tbody>${L.slice(0, max).map(fila).join('') || vacio(movs.length ? 'Ningún movimiento coincide con estos filtros.' : 'Todavía no hay movimientos.', 9)}</tbody></table></div>
      ${L.length > 200 ? `<div class="more"><button class="btn sm ghost" id="mv-mas">${F.todos ? 'Ver menos' : `Ver los ${L.length}`}</button></div>` : ''}`,
    { cuenta: L.length, hint: F.viejos ? 'Todo el historial. Deuda suma, Entrega resta' : `Desde junio 2026; ${movs.filter(m => m.f < DESDE).length} anteriores ocultos, pero suman al saldo` })}</div>`;
  const mas = $('#mv-mas'); if (mas) mas.addEventListener('click', () => { F.todos = !F.todos; lista(movs); });
  for (const inp of document.querySelectorAll('#mv-lista .obs-in')) {
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); else if (e.key === 'Escape') { inp.value = inp.defaultValue; inp.blur(); } });
    inp.addEventListener('change', async () => {
      const { error } = await sb.from('movimientos').update({ obs: inp.value.trim(), updated_at: new Date().toISOString() }).eq('id', inp.dataset.id);
      if (error) aviso('No se pudo guardar la observación.', true); else { inp.defaultValue = inp.value; aviso('Observación guardada'); }
    });
  }
}

// ---------- cargar un movimiento ----------
function buscarCliente(txt) {
  const v = norm(txt).trim(); if (!v) return null;
  const exacto = S.clientes.find(c => norm(etiquetaCC(c)) === v || norm(c.razon_social) === v);
  if (exacto) return exacto;
  const cod = v.match(/^(\d+)\b/);
  return cod ? S.clientes.find(c => String(c.codigo) === cod[1]) || null : null;
}
function formMov(cid, tipo) {
  if (!S.puedeMov) { aviso(SOLO, true); return; }
  const c = cid ? S.porId.get(cid) : null, t = TIPOS.includes(tipo) ? tipo : 'Entrega';
  const lista = S.clientes.slice().sort((a, b) => (a.codigo ?? 1e9) - (b.codigo ?? 1e9) || a.razon_social.localeCompare(b.razon_social));
  abrirModal(`<h2>${t === 'Entrega' ? 'Registrar pago' : t === 'Deuda' ? 'Registrar venta a cuenta' : 'Registrar movimiento'}</h2><form class="grid">
      ${campo('cliente', 'Cliente', c ? etiquetaCC(c) : '', { full: true, req: true, ph: 'Código o nombre', extra: 'list="dl-cc" autocomplete="off"' })}
      <datalist id="dl-cc">${lista.map(x => `<option value="${esc(etiquetaCC(x))}">`).join('')}</datalist>
      ${campo('f', 'Fecha', hoy(), { tipo: 'date', req: true })}${selector('tipo', 'Tipo', TIPOS, t)}
      ${campo('monto', 'Monto ($)', '', { tipo: 'number', req: true, ph: '500000', extra: 'step="0.01"' })}${selector('medio', 'Medio de pago', MEDIOS, '')}
      ${campo('comp', 'Factura o NV (opcional)', '', { full: true, ph: 'Ej.: COT-11-574' })}
      ${campo('obs', 'Observaciones (opcional)', '', { full: true })}
      <p class="sub full" style="margin:0">Deuda suma al saldo y Entrega lo resta: cargá el monto sin signo. En Ajuste, un monto negativo resta y uno positivo suma.</p>
      ${botonesForm()}</form>`, {
    onSubmit: async o => {
      const cli = buscarCliente(o.cliente);
      if (!cli) { aviso('No encontré ese cliente. Elegilo de la lista.', true); return false; }
      let monto = Number(o.monto);
      if (!isFinite(monto) || monto === 0) { aviso('Cargá un monto distinto de cero.', true); return false; }
      monto = o.tipo === 'Deuda' ? Math.abs(monto) : o.tipo === 'Entrega' ? -Math.abs(monto) : monto;
      const id = 'm-' + o.f + '-' + Math.random().toString(36).slice(2, 8);
      await q(sb.from('movimientos').insert({ id, f: o.f, cid: cli.id, tipo: o.tipo, monto, comp: o.comp, medio: o.medio, obs: o.obs, creado: new Date().toISOString() }));
      aviso(o.tipo === 'Entrega' ? 'Pago guardado' : 'Movimiento guardado');
      await ui.refrescar();
    },
  });
}

registrar({
  'mov-nuevo': d => formMov(d.cid, d.tipo),
  'mov-ver': d => { const c = S.porId.get(d.cid); return ui.irA('movimientos', { q: c ? c.razon_social : '' }); },
  'mov-borrar': async (d, a) => {
    if (!S.puedeMov) { aviso(SOLO, true); return; }
    if (!a.dataset.confirmar) { a.dataset.confirmar = '1'; a.textContent = 'Borrar'; a.classList.add('danger'); return; }
    await q(sb.from('movimientos').delete().eq('id', d.id));
    aviso('Movimiento borrado'); await ui.refrescar();
  },
});
