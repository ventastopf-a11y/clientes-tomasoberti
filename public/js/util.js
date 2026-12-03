// Funciones comunes de la interfaz: formatos, ventanas emergentes, avisos y formularios.
export const $ = (s, el = document) => el.querySelector(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// ---------- fechas (siempre en hora de Argentina, como la base) ----------
export const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });
export const sumarDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const diasEntre = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
export const fd = iso => { if (!iso) return '—'; const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}/${y.slice(2)}`; };

// ---------- números ----------
export const pesos = n => (n == null || isNaN(n)) ? '—' : (n < 0 ? '-' : '') + '$' + Math.round(Math.abs(n)).toLocaleString('es-AR');
export const pesos2 = n => (n == null || isNaN(n)) ? '—' : (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('es-AR',
  Number.isInteger(Math.round(n * 100) / 100) ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const porc = v => v == null ? '—' : (v > 0 ? '+' : '') + Math.round(v * 100) + '%';
export const numero = n => n == null ? '—' : Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 });

// ---------- estados ----------
export const ESTADO_CLS = { activo: 'ok', en_riesgo: 'warn', inactivo: 'bad', perdido: '', prospecto: 'info', contactado: 'info', negociando: 'sleep' };
export const CAPTACION = ['prospecto', 'contactado', 'negociando'];
// el nombre lo da la tabla `estados` (se carga al entrar); si todavía no está, se arma con la clave
export const nombreEstado = (e, estados) => (estados && estados.get(e)?.nombre) || String(e || '').replace('_', ' ').replace(/^./, c => c.toUpperCase());
export const pill = (t, cls = '') => `<span class="pill ${cls}">${esc(t)}</span>`;
export const pillEstado = (e, estados) => `<span class="pill estado ${ESTADO_CLS[e] ?? ''}">${esc(nombreEstado(e, estados))}</span>`;
export const opciones = (lista, sel) => lista.map(v => { const [val, txt] = Array.isArray(v) ? v : [v, v]; return `<option value="${esc(val)}"${String(val) === String(sel ?? '') ? ' selected' : ''}>${esc(txt)}</option>`; }).join('');
export const vacio = (txt, cols) => cols ? `<tr><td colspan="${cols}" class="empty">${esc(txt)}</td></tr>` : `<div class="empty">${esc(txt)}</div>`;
export const tarjeta = (titulo, cuerpo, { hint = '', cuenta = null, acciones = '' } = {}) => `<section class="card">
  <div class="card-h"><h2>${esc(titulo)}${cuenta != null ? `<span class="count">${cuenta}</span>` : ''}</h2>${acciones || (hint ? `<span class="hint">${esc(hint)}</span>` : '')}</div>${cuerpo}</section>`;
export const kpi = (lbl, val, sub = '') => `<div class="kpi"><span class="lbl">${esc(lbl)}</span><span class="val num">${val}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</div>`;
export const telLink = t => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 8 ? `<a class="wa" href="https://wa.me/${d}" target="_blank" rel="noopener">WhatsApp</a>` : ''; };

// ---------- ventana emergente ----------
let alCerrar = null;
export function abrirModal(html, { onSubmit, onClose } = {}) {
  const m = $('#modal'), box = $('#modal-in');
  box.innerHTML = html;
  m.hidden = false;
  alCerrar = onClose || null;
  const form = box.querySelector('form');
  if (form && onSubmit) {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = form.querySelector('button.primary');
      if (btn) btn.disabled = true;
      try { if (await onSubmit(datosForm(form), form) !== false) cerrarModal(); }
      catch (err) { aviso(mensajeError(err), true); }
      finally { if (btn) btn.disabled = false; }
    });
  }
  const primero = box.querySelector('input:not([type=hidden]), select, textarea');
  if (primero) primero.focus();
  return box;
}
export function cerrarModal() {
  $('#modal').hidden = true; $('#modal-in').innerHTML = '';
  const f = alCerrar; alCerrar = null; if (f) f();
}
export const botonesForm = (txt = 'Guardar') => `<div class="form-actions"><button type="button" class="btn" data-act="cerrar-modal">Cancelar</button><button class="btn primary">${esc(txt)}</button></div>`;

// ---------- formularios ----------
export function datosForm(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'file') o[el.name] = el.files && el.files[0] || null;
    else o[el.name] = typeof el.value === 'string' ? el.value.trim() : el.value;
  }
  return o;
}
export const campo = (nombre, etiqueta, valor = '', { tipo = 'text', full = false, req = false, ph = '', extra = '' } = {}) =>
  `<label class="f${full ? ' full' : ''}">${esc(etiqueta)}<input name="${nombre}" type="${tipo}" value="${esc(valor ?? '')}"${req ? ' required' : ''}${ph ? ` placeholder="${esc(ph)}"` : ''} ${extra}></label>`;
export const selector = (nombre, etiqueta, lista, valor, { full = false } = {}) =>
  `<label class="f${full ? ' full' : ''}">${esc(etiqueta)}<select name="${nombre}">${opciones(lista, valor)}</select></label>`;
export const texto = (nombre, etiqueta, valor = '', ph = '') =>
  `<label class="f full">${esc(etiqueta)}<textarea name="${nombre}" rows="3"${ph ? ` placeholder="${esc(ph)}"` : ''}>${esc(valor ?? '')}</textarea></label>`;

// ---------- avisos ----------
let tAviso;
export function aviso(t, error = false) {
  const el = $('#toast');
  el.textContent = t; el.className = error ? 'err' : ''; el.hidden = false;
  clearTimeout(tAviso); tAviso = setTimeout(() => { el.hidden = true; }, error ? 6000 : 2500);
}
export function mensajeError(e) {
  const m = (e && (e.message || e.error_description)) || String(e);
  if (/row-level security|permission denied|42501/i.test(m)) return 'La base no dejó guardar: tu usuario no tiene permiso para esto.';
  if (/duplicate key|23505/i.test(m)) return 'Ya existe un registro igual (revisá el código o el comprobante).';
  if (/fetch|network/i.test(m)) return 'Sin conexión con la base. Revisá internet y probá de nuevo.';
  return 'No se pudo guardar: ' + m;
}
