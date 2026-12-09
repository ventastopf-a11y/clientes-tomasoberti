// Sección "Contabilium" de Ajustes: estado de la carga diaria, botones para traer facturas y
// la lista de clientes de Contabilium que no cruzaron con la cartera (vincular o marcar "No es de la cartera").
// Lee con el usuario de la app; todo lo que escribe lo hace la función del servidor sincronizar-contabilium.
(() => {
  'use strict';
  const FN = 'sincronizar-contabilium';
  let A = null;            // ayudantes de la app: { clientes, esc, fd, money2, toast, card }
  let datos = null;        // { ultima, sin } leídos de la base
  let cargando = false, ocupado = false, mensaje = '', busca = '', confirmar = null;
  const $ = s => document.querySelector(s);
  const sb = () => window.CARTERA_SB;
  const pal = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['srl', 'sas'].includes(w));

  async function leer() {
    if (cargando || !sb()) return;
    cargando = true;
    try {
      const [u, s] = await Promise.all([
        sb().from('contabilium_cargas').select('*').order('inicio', { ascending: false }).limit(1),
        sb().from('contabilium_sin_vincular').select('*').order('total', { ascending: false }).limit(500),
      ]);
      if (u.error || s.error) throw u.error || s.error;
      datos = { ultima: u.data[0] || null, sin: s.data };
    } catch (e) {
      datos = { error: (e && e.message) || String(e) };
    } finally { cargando = false; dibujar(); }
  }

  async function llamar(cuerpo) {
    const { data, error } = await sb().functions.invoke(FN, { body: cuerpo });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); msg = j.error || msg; } catch { /* sin detalle */ }
      throw new Error(msg);
    }
    if (data && data.ok === false) throw new Error(data.error);
    return data;
  }
  const resumen = r => [`${r.leidos} comprobantes leídos`, `${r.nuevas} compras nuevas`, r.completadas ? `${r.completadas} compras cargadas a mano completadas` : '', r.ajustes ? `${r.ajustes} notas de crédito/débito` : '', r.vinculados ? `${r.vinculados} clientes vinculados solos` : ''].filter(Boolean).join(' · ');
  const progreso = t => { mensaje = t; const z = $('#cb-progreso'); if (z) z.innerHTML = t; };

  // cliente de la cartera más parecido (al menos 2 palabras en común), sin otro Id de Contabilium
  function sugerido(nombre) {
    const p = new Set(pal(nombre)); let mejor = null, max = 1;
    for (const [id, c] of A.clientes) {
      if (c.idContabilium) continue;
      const n = new Set([...pal(c.nombre), ...pal(c.facturar)].filter(w => p.has(w))).size;
      if (n > max) { max = n; mejor = id; }
    }
    return mejor;
  }

  function dibujar() {
    const z = $('#cb-zona'); if (!z || !A) return;
    const { esc, fd, money2, card } = A;
    if (!datos) { z.innerHTML = card('Contabilium', '', '<div class="card-b sub">Cargando…</div>'); return; }
    if (datos.error) { z.innerHTML = card('Contabilium', '', `<div class="card-b"><div class="alertbox warn"><b>Falta preparar la base</b><span>Corré supabase/contabilium.sql en Supabase → SQL Editor. (${esc(datos.error)})</span></div></div>`); return; }
    const u = datos.ultima;
    const estado = !u ? 'Todavía no se trajo nada de Contabilium.'
      : u.error ? `<span class="pill bad">Error</span> ${esc(fd(u.inicio.slice(0, 10)))}: ${esc(u.error)}`
      : !u.fin ? `<span class="pill warn">En curso</span> desde ${new Date(u.inicio).toLocaleTimeString('es-AR')}`
      : `<span class="pill ok">Bien</span> Última carga: <b>${new Date(u.fin).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</b> · del ${fd(u.desde)} al ${fd(u.hasta)} · ${u.leidos} comprobantes leídos · ${u.nuevas} compras nuevas`;
    const q = pal(busca).join(' ');
    const sin = datos.sin.filter(s => !q || pal(s.razon_social).join(' ').includes(q) || String(s.cuit || '').includes(busca.replace(/\D/g, '') || '¬'));
    const opciones = [...A.clientes].filter(([, c]) => !c.idContabilium).sort((a, b) => String(a[1].nombre).localeCompare(String(b[1].nombre)));
    const fila = s => {
      const sug = sugerido(s.razon_social);
      return `<tr data-id="${esc(s.id_cliente)}"><td><b>${esc(s.razon_social || '(sin nombre)')}</b><div class="sub">${s.cuit ? 'CUIT ' + esc(s.cuit) : 'Id ' + esc(s.id_cliente)}</div></td>
        <td class="n">${s.comprobantes}</td><td class="n">${money2(Number(s.total))}</td><td class="n">${fd(s.ultima)}</td>
        <td><select data-cb="cliente" aria-label="Cliente de la cartera"><option value="">Elegí el cliente…</option>${opciones.map(([id, c]) => `<option value="${esc(id)}"${id === sug ? ' selected' : ''}>${esc(c.nombre)}</option>`).join('')}</select></td>
        <td style="white-space:nowrap"><button class="btn sm primary" data-cb="vincular">Vincular</button> <button class="btn sm ghost" data-cb="ignorar">${confirmar === s.id_cliente ? '¿Seguro? Tocá de nuevo' : 'No es de la cartera'}</button></td></tr>`;
    };
    z.innerHTML = card('Contabilium', 'Se trae solo todos los días. Solo entran las facturas de clientes de la cartera', `<div class="card-b" style="display:grid;gap:10px">
        <p style="margin:0">${estado}</p>
        <div class="chips"><button class="btn primary" id="cb-ahora"${ocupado ? ' disabled' : ''}>Traer facturas ahora</button><button class="btn" id="cb-historial"${ocupado ? ' disabled' : ''}>Cargar historial desde 01/01/25</button><button class="btn ghost" id="cb-prueba"${ocupado ? ' disabled' : ''}>Probar conexión</button></div>
        <div class="sub" id="cb-progreso">${mensaje}</div></div>`)
      + card('Clientes de Contabilium sin vincular', 'Sus facturas no entran hasta que los vincules. Si no es cliente mayorista, marcalo y no aparece más', `<div class="card-b" style="display:grid;gap:10px">
        <input id="cb-busca" placeholder="Buscar por nombre o CUIT" value="${esc(busca)}">
        ${datos.sin.length ? `<div class="tbl-wrap"><table class="items" id="cb-sin-cruce"><thead><tr><th>En Contabilium</th><th style="text-align:right">Compr.</th><th style="text-align:right">Total</th><th style="text-align:right">Última</th><th>Cliente de la cartera</th><th></th></tr></thead>
        <tbody>${sin.slice(0, 100).map(fila).join('') || '<tr><td colspan="6" class="empty">Nada con esa búsqueda.</td></tr>'}</tbody></table></div>
        ${sin.length > 100 ? `<p class="sub" style="margin:0">Se muestran 100 de ${sin.length}. Buscá para encontrar el resto.</p>` : ''}` : '<p class="sub" style="margin:0">No hay clientes sin vincular.</p>'}</div>`, datos.sin.length);
  }

  async function accion(fn) {
    if (ocupado) return;
    ocupado = true; dibujar();
    try { await fn(); } catch (e) { progreso(`<span class="pill bad">Error</span> ${A.esc(e.message)}`); A.toast(e.message, true); }
    finally { ocupado = false; await leer(); }
  }
  const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });

  document.addEventListener('click', e => {
    const b = e.target.closest('#cb-zona button'); if (!b || !A) return;
    if (b.id === 'cb-prueba') accion(async () => {
      progreso('Probando la conexión…');
      const r = await llamar({ prueba: true });
      const e = r.como_se_carga;
      const ej = e ? `<br><b>Ejemplo para comparar con Contabilium:</b> ${A.esc(e.tipo_fc)} ${A.esc(e.numero)} · ${A.esc(e.razon_social)} · ${A.fd(e.fecha)} · total ${A.money2(e.total_con_iva)} (sin IVA ${A.money2(e.total_sin_iva)})` : '';
      progreso(`Conexión bien. Últimos 30 días: ${r.en_esta_pagina} comprobantes en la primera página (${r.paginas} páginas). Tipos: ${A.esc((r.tipos || []).join(', '))}.${ej}<br>Campos del comprobante: ${A.esc((r.campos_comprobante || []).join(', '))}<br>Campos del cliente: ${A.esc((r.campos_cliente || []).join(', '))}`);
    });
    else if (b.id === 'cb-ahora') accion(async () => {
      progreso('Trayendo facturas…');
      progreso('Listo: ' + resumen(await llamar({})));
    });
    else if (b.id === 'cb-historial') accion(async () => {
      let desde = '2025-01-01'; const t = { leidos: 0, nuevas: 0, completadas: 0, ajustes: 0, vinculados: 0 };
      for (let vuelta = 1; desde && vuelta <= 60; vuelta++) {
        progreso(`Cargando historial desde ${A.fd(desde)}… (parte ${vuelta}). No cierres la página.`);
        // si una parte falla (corte de red o de tiempo), se reintenta una vez: lo ya cargado no se repite
        const r = await llamar({ desde, hasta: hoy() }).catch(() => new Promise(ok => setTimeout(ok, 5000)).then(() => llamar({ desde, hasta: hoy() })));
        for (const k of Object.keys(t)) t[k] += r[k] || 0;
        desde = r.completo ? null : r.siguiente;
      }
      progreso('Historial cargado: ' + resumen(t) + '.');
    });
    else if (b.dataset.cb === 'vincular') {
      const tr = b.closest('tr'), cid = tr.querySelector('select').value;
      if (!cid) { A.toast('Elegí el cliente de la cartera.', true); return; }
      accion(async () => {
        progreso('Vinculando y pasando sus facturas…');
        const r = await llamar({ vincular: { id_cliente: tr.dataset.id, cid } });
        progreso(''); A.toast(`Vinculado: ${r.nuevas + r.completadas} compras pasadas a la ficha`);
      });
    } else if (b.dataset.cb === 'ignorar') {
      const tr = b.closest('tr'), id = tr.dataset.id;
      if (confirmar !== id) { confirmar = id; dibujar(); return; }
      confirmar = null;
      accion(async () => {
        await llamar({ ignorar: { id_cliente: id, razon_social: (datos.sin.find(s => s.id_cliente === id) || {}).razon_social || '' } });
        A.toast('Listo: no vuelve a aparecer');
      });
    }
  });
  document.addEventListener('input', e => {
    if (e.target.id !== 'cb-busca') return;
    busca = e.target.value; const pos = e.target.selectionStart;
    dibujar(); const i = $('#cb-busca'); if (i) { i.focus(); i.setSelectionRange(pos, pos); }
  });

  // La app llama a esto cada vez que dibuja Ajustes (incluye un <div id="cb-zona">)
  window.Contabilium = {
    montar(ayudantes) {
      A = ayudantes;
      dibujar();
      if (!datos && !cargando) leer();
    },
  };
})();
