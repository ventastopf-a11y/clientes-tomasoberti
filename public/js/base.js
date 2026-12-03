// Conexión con Supabase: ingreso, permisos y lectura de la cartera.
// La URL y la clave pública vienen de config.js (lo arma build.mjs con las variables de Vercel).
// Lo que protege los datos son las políticas de la base (supabase/v2/schema.sql), no esta clave.
import { $, esc, hoy } from './util.js';

const CFG = window.CARTERA_CONFIG || {};
export const sb = CFG.url && CFG.anonKey && window.supabase
  ? window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

// Estado compartido entre pantallas
export const S = {
  email: '',
  puedeMov: false,
  param: new Map(),     // clave → valor
  estados: new Map(),   // estado → { nombre, accion_sugerida, plazo_dias, orden }
  clientes: [],         // un registro por cliente con su estado, categoría, indicadores, saldo, ventana y próxima tarea
  porId: new Map(),
};
export const param = clave => Number(S.param.get(clave));

// Devuelve los datos o lanza el error de la base
export async function q(promesa) {
  const { data, error } = await promesa;
  if (error) throw error;
  return data;
}
// Lee una tabla entera de a 1000 filas (Supabase no devuelve más por consulta)
export async function todo(armar) {
  const out = [];
  for (let desde = 0; ; desde += 1000) {
    const filas = await q(armar().range(desde, desde + 999));
    out.push(...filas);
    if (filas.length < 1000) return out;
  }
}

// ---------- ingreso ----------
function pantallaIngreso() {
  return new Promise(resolve => {
    const box = document.createElement('div');
    box.id = 'login';
    box.innerHTML = `<form><h2>Cartera Mayorista</h2><p class="sub" style="margin:0">Tomás Oberti Supplies · Ingresá con tu usuario</p>
      <label class="f">Email<input name="email" type="email" autocomplete="username" required></label>
      <label class="f">Contraseña<input name="pass" type="password" autocomplete="current-password" required></label>
      <button class="btn primary">Ingresar</button><p class="lg-msg"></p></form>`;
    document.body.appendChild(box);
    const form = box.querySelector('form');
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const btn = form.querySelector('button'); btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({ email: form.email.value.trim(), password: form.pass.value });
      btn.disabled = false;
      if (error) { form.querySelector('.lg-msg').textContent = 'Email o contraseña incorrectos.'; return; }
      box.remove();
      resolve();
    });
  });
}
export async function salir() { await sb.auth.signOut(); location.reload(); }

// Entra, revisa que el usuario esté habilitado y lee parámetros y estados. Devuelve un texto si algo falla.
export async function iniciar() {
  if (!sb) return 'Falta la configuración de Supabase (SUPABASE_URL y SUPABASE_ANON_KEY en Vercel).';
  const { data } = await sb.auth.getSession();
  if (!data.session) await pantallaIngreso();
  const { data: u } = await sb.auth.getUser();
  S.email = (u && u.user && u.user.email) || '';
  const ok = await sb.rpc('es_permitido');
  if (ok.error) return `No se pudo verificar el acceso (${ok.error.message}). Revisá que se haya corrido supabase/v2/schema.sql.`;
  if (!ok.data) return `El usuario ${S.email} entró pero no está habilitado. En Supabase → SQL Editor: insert into public.permitidos (email) values ('${S.email}');`;
  const pm = await sb.rpc('puede_movimientos');
  S.puedeMov = !pm.error && !!pm.data;
  await cargarConfiguracion();
  return '';
}

export async function cargarConfiguracion() {
  const [ps, es] = await Promise.all([q(sb.from('parametros').select('*')), q(sb.from('estados').select('*').order('orden'))]);
  S.param = new Map(ps.map(p => [p.clave, p.valor]));
  S.estados = new Map(es.map(e => [e.estado, e]));
}

// ---------- la cartera ----------
// Junta en un solo registro por cliente lo que calculan las vistas de la base.
export async function cargarCartera() {
  const [cls, est, cat, ind, sal, ven, tar] = await Promise.all([
    todo(() => sb.from('clientes').select('*').order('razon_social')),
    todo(() => sb.from('v_estado_cliente').select('*')),
    todo(() => sb.from('v_categoria_abc').select('cliente_id, categoria, puesto')),
    todo(() => sb.from('v_indicadores_cliente').select('*')),
    todo(() => sb.from('saldos').select('*')),
    todo(() => sb.from('v_ventanas').select('*').eq('estado', 'abierta')),
    todo(() => sb.from('tareas').select('cliente_id, accion, vence').eq('hecha', false).order('vence')),
  ]);
  const mapa = (filas, k = 'cliente_id') => new Map(filas.map(f => [f[k], f]));
  const E = mapa(est), C = mapa(cat), I = mapa(ind), SA = mapa(sal, 'cid'), V = mapa(ven);
  const T = new Map();
  for (const t of tar) if (!T.has(t.cliente_id)) T.set(t.cliente_id, t);
  S.clientes = cls.map(c => ({
    ...c,
    estado: E.get(c.id)?.estado || 'prospecto',
    dias_sin_comprar: E.get(c.id)?.dias_sin_comprar ?? null,
    categoria: C.get(c.id)?.categoria || '',
    ind: I.get(c.id) || {},
    saldo: SA.has(c.id) ? Number(SA.get(c.id).saldo) : null,
    ultimo_pago: SA.get(c.id)?.ultimo_pago || null,
    ventana: V.get(c.id) || null,
    proxima: T.get(c.id) || null,
  }));
  S.porId = new Map(S.clientes.map(c => [c.id, c]));
  return S.clientes;
}

// Crea y cierra las tareas automáticas (la base decide cuáles). Se llama al abrir Hoy y después de cambiar un estado.
export async function generarTareas() {
  const { error } = await sb.rpc('generar_tareas');
  if (error) console.error('generar_tareas', error);
}

// Sube un comprobante a Storage y devuelve su nombre; se abre con un link firmado que vale 5 minutos
export async function subirArchivo(archivo) {
  const nombre = hoy() + '-' + crypto.randomUUID().replace(/-/g, '') + (/\.pdf$/i.test(archivo.name) ? '.pdf' : '');
  await q(sb.storage.from('comprobantes').upload(nombre, archivo, { contentType: archivo.type || 'application/octet-stream' }));
  return nombre;
}
export async function abrirArchivo(nombre) {
  const w = window.open('', '_blank');
  const { data, error } = await sb.storage.from('comprobantes').createSignedUrl(nombre, 300);
  if (error || !data) { if (w) w.close(); alert('No se pudo abrir el comprobante.'); return; }
  if (w) w.location = data.signedUrl; else location.href = data.signedUrl;
}

export function avisoFijo(txt) {
  const el = $('#banner');
  el.hidden = !txt;
  $('#banner-t').innerHTML = esc(txt);
}
