// Arranque de la app: ingreso, pestañas y clics.
import { $, aviso, cerrarModal, fd, hoy, mensajeError } from './util.js';
import { S, iniciar, cargarCartera, generarTareas, salir, avisoFijo } from './base.js';
import { acciones, registrar, ui } from './acciones.js';
import * as hoyP from './hoy.js';
import * as clientesP from './clientes.js';
import * as cuentasP from './cuentas.js';
import * as movsP from './movimientos.js';
import * as paramsP from './parametros.js';
import { fichaAbierta, redibujarFicha, cerrarFicha } from './ficha.js';
import './ficha-acciones.js';

const PANTALLAS = { hoy: hoyP, clientes: clientesP, cuentas: cuentasP, movimientos: movsP, parametros: paramsP };
let actual = 'hoy';

async function mostrar(tab, opciones) {
  if (!PANTALLAS[tab]) tab = 'hoy';
  actual = tab;
  for (const b of document.querySelectorAll('#tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  try { history.replaceState(null, '', '#' + tab); } catch { /* sin historial (vista previa) */ }
  try { await PANTALLAS[tab].mostrar($('#main'), opciones); }
  catch (e) { console.error(e); $('#main').innerHTML = `<div class="card"><div class="empty">No se pudo cargar esta pantalla: ${mensajeError(e).replace(/^No se pudo guardar: /, '')}</div></div>`; }
}

ui.irA = (tab, opciones) => { cerrarFicha(); window.scrollTo(0, 0); return mostrar(tab, opciones); };
ui.refrescar = async ({ tareas = false } = {}) => {
  if (tareas) await generarTareas();
  await cargarCartera();
  await mostrar(actual);
  if (fichaAbierta()) await redibujarFicha();
};

registrar({
  'salir': salir,
  'cerrar-modal': cerrarModal,
});

document.addEventListener('click', async e => {
  const tab = e.target.closest('#tabs [data-tab]');
  if (tab) { cerrarFicha(); window.scrollTo(0, 0); mostrar(tab.dataset.tab); return; }
  const a = e.target.closest('[data-act]');
  if (!a || !acciones[a.dataset.act]) return;
  e.preventDefault();
  try { await acciones[a.dataset.act](a.dataset, a, e); }
  catch (err) { console.error(err); aviso(mensajeError(err), true); }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#modal').hidden) cerrarModal(); else if (fichaAbierta()) cerrarFicha();
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') cerrarModal(); });

(async () => {
  $('#hoy-lbl').textContent = 'Tomás Oberti Supplies · ' + fd(hoy());
  const problema = await iniciar();
  if (problema) { avisoFijo(problema); $('#main').innerHTML = ''; return; }
  $('#btn-pago').hidden = !S.puedeMov;
  await generarTareas();
  await cargarCartera();
  const inicio = (location.hash || '').slice(1);
  await mostrar(PANTALLAS[inicio] ? inicio : 'hoy');
})().catch(e => { console.error(e); avisoFijo('No se pudo conectar con la base: ' + (e && e.message)); });
