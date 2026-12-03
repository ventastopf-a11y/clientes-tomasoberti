// Formularios y botones de la ficha: cliente, personas de contacto, interacciones, tareas y pedidos.
import { esc, hoy, pesos, aviso, abrirModal, botonesForm, campo, selector, texto, nombreEstado, CAPTACION } from './util.js';
import { S, sb, q, param, subirArchivo, abrirArchivo } from './base.js';
import { registrar, ui } from './acciones.js';
import { abrirFicha } from './ficha.js';

const CANALES = ['WhatsApp', 'Llamado', 'Visita', 'Mail'];
const DESCUENTOS = [[0, 'Sin descuento'], [5, '5%'], [10, '10%'], [15, '15%']];
const yo = () => S.email.split('@')[0];
const nulo = v => (v === '' || v == null ? null : v);

// ---------- cliente ----------
function formCliente(c) {
  const nuevo = !c;
  c = c || { estado: 'prospecto', estado_manual: 'prospecto', descuento_especial: 0, ind: {} };
  const compro = !!c.ind.ultima_compra;
  // con compras el estado lo calcula la base; a mano solo se puede marcar perdido
  const estados = compro ? [['', c.estado === 'perdido' ? 'Según las compras' : `Según las compras (hoy: ${nombreEstado(c.estado, S.estados)})`], ['perdido', 'Perdido']]
    : [...CAPTACION, 'perdido'].map(e => [e, nombreEstado(e, S.estados)]);
  const actual = compro ? (c.estado_manual === 'perdido' ? 'perdido' : '') : (c.estado_manual || 'prospecto');
  abrirModal(`<h2>${nuevo ? 'Nuevo cliente' : 'Editar ' + esc(c.razon_social)}</h2><form class="grid">
      ${campo('razon_social', 'Razón social o nombre', c.razon_social, { full: true, req: true })}
      ${campo('cuit', 'CUIT', c.cuit)}${campo('zona', 'Zona', c.zona)}
      ${campo('rubro', 'Rubro', c.rubro, { ph: 'Ej.: estudio, distribuidor' })}${campo('vendedor', 'Vendedor', c.vendedor)}
      ${selector('descuento_especial', 'Descuento especial', DESCUENTOS, c.descuento_especial)}
      ${campo('codigo', 'Código de cuenta corriente', c.codigo, { tipo: 'number' })}
      ${campo('id_contabilium', 'Id en Contabilium', c.id_contabilium, { ph: 'Para la carga automática' })}
      ${selector('estado_manual', 'Estado', estados, actual)}
      ${campo('motivo_perdido', 'Motivo (si está perdido)', c.motivo_perdido, { full: true })}
      ${texto('notas', 'Notas', c.notas)}
      ${botonesForm()}</form>`, {
    onSubmit: async o => {
      const fila = {
        razon_social: o.razon_social, cuit: nulo(o.cuit), zona: o.zona, rubro: o.rubro, vendedor: o.vendedor,
        descuento_especial: Number(o.descuento_especial) || 0, codigo: nulo(o.codigo) && Number(o.codigo),
        id_contabilium: nulo(o.id_contabilium), estado_manual: nulo(o.estado_manual), notas: o.notas,
        motivo_perdido: o.estado_manual === 'perdido' ? o.motivo_perdido : '',
        perdido_el: o.estado_manual === 'perdido' ? (c.estado_manual === 'perdido' && c.perdido_el ? c.perdido_el : hoy()) : null,
      };
      let id = c.id;
      if (nuevo) id = (await q(sb.from('clientes').insert(fila).select('id').single())).id;
      else await q(sb.from('clientes').update(fila).eq('id', id));
      aviso(nuevo ? 'Cliente creado' : 'Cliente guardado');
      await ui.refrescar({ tareas: true });
      if (nuevo) abrirFicha(id);
    },
  });
}

// ---------- interacción (registrar un contacto) ----------
function formContacto(cid, tareaId) {
  const c = S.porId.get(cid);
  abrirModal(`<h2>Contacto con ${esc(c ? c.razon_social : '')}</h2><form class="grid">
      ${campo('fecha', 'Fecha', hoy(), { tipo: 'date', req: true })}
      ${selector('canal', 'Canal', CANALES, 'WhatsApp')}
      ${campo('resultado', 'Qué pasó', '', { full: true, req: true, ph: 'Ej.: le pasé la lista, compra la semana que viene' })}
      ${texto('notas', 'Notas (opcional)')}
      ${tareaId ? '<label class="chk full"><input type="checkbox" name="cerrar" checked> Marcar la tarea como hecha</label>' : ''}
      <p class="sub full" style="margin:0">Si querés acordarte de algo puntual, cargá una tarea (opcional):</p>
      ${campo('accion', 'Próxima tarea', '', { ph: 'Ej.: pasarle precios de VICE' })}${campo('vence', 'Para el', '', { tipo: 'date' })}
      ${botonesForm()}</form>`, {
    onSubmit: async o => {
      if (o.accion && !o.vence) { aviso('Poné la fecha de la próxima tarea (o dejala vacía).', true); return false; }
      await q(sb.from('interacciones').insert({ cliente_id: cid, fecha: o.fecha, canal: o.canal, resultado: o.resultado, notas: o.notas, usuario: yo() }));
      if (tareaId && o.cerrar) await marcarHecha(tareaId);
      if (o.accion) await q(sb.from('tareas').insert({ cliente_id: cid, accion: o.accion, vence: o.vence, origen: 'manual', usuario: yo() }));
      aviso('Contacto registrado');
      await ui.refrescar({ tareas: true });
    },
  });
}

const marcarHecha = id => q(sb.from('tareas').update({ hecha: true, hecha_el: hoy(), usuario: yo() }).eq('id', id));

// ---------- pedido cargado a mano (hasta que funcione la carga de Contabilium) ----------
function formPedido(cid) {
  const c = S.porId.get(cid);
  abrirModal(`<h2>Pedido de ${esc(c ? c.razon_social : '')}</h2><form class="grid">
      ${campo('fecha', 'Fecha', hoy(), { tipo: 'date', req: true })}
      ${selector('tipo_fc', 'Tipo', ['Factura', 'Nota de crédito'], 'Factura')}
      ${campo('numero', 'Número', '', { ph: 'Ej.: FCB 0003-00001234' })}
      ${campo('total_con_iva', 'Total con IVA ($)', '', { tipo: 'number', req: true, extra: 'step="0.01" min="0"' })}
      ${campo('unidades', 'Unidades', '', { tipo: 'number', extra: 'step="1" min="0"' })}
      <label class="f full">Comprobante (opcional, PDF o foto)<input type="file" name="archivo" accept="application/pdf,image/*"></label>
      <p class="sub full" style="margin:0">Cuenta para el mínimo de ${pesos(param('monto_minimo'))}. La nota de crédito se guarda en negativo y resta en su ventana.</p>
      ${botonesForm()}</form>`, {
    onSubmit: async o => {
      const signo = o.tipo_fc === 'Nota de crédito' ? -1 : 1;
      const total = Math.abs(Number(o.total_con_iva)), unidades = Math.abs(Number(o.unidades) || 0);
      if (!total) { aviso('Cargá el total.', true); return false; }
      const archivo = o.archivo ? await subirArchivo(o.archivo) : null;
      await q(sb.from('pedidos').insert({ cliente_id: cid, fecha: o.fecha, tipo_fc: o.tipo_fc, numero: o.numero, total_con_iva: signo * total, unidades: signo * unidades, origen: 'manual', archivo }));
      aviso('Pedido guardado');
      await ui.refrescar({ tareas: true });
    },
  });
}

// ---------- botones ----------
const confirmar = (a, txt = 'Borrar') => {
  if (a.dataset.confirmar) return true;
  a.dataset.confirmar = '1'; a.textContent = txt; a.classList.add('danger');
  setTimeout(() => { delete a.dataset.confirmar; a.textContent = '✕'; a.classList.remove('danger'); }, 4000);
  return false;
};

registrar({
  'cliente-nuevo': () => formCliente(null),
  'cliente-editar': d => formCliente(S.porId.get(d.id)),
  'contacto-nuevo': d => formContacto(d.cid, d.tarea),
  'tarea-hecha': async d => { await marcarHecha(d.id); aviso('Tarea hecha'); await ui.refrescar({ tareas: true }); },
  'tarea-nueva': d => abrirModal(`<h2>Nueva tarea</h2><form class="grid">
      ${campo('accion', 'Qué hay que hacer', '', { full: true, req: true })}${campo('vence', 'Para el', hoy(), { tipo: 'date', req: true })}
      ${botonesForm()}</form>`, {
    onSubmit: async o => {
      await q(sb.from('tareas').insert({ cliente_id: d.cid, accion: o.accion, vence: o.vence, origen: 'manual', usuario: yo() }));
      aviso('Tarea guardada'); await ui.refrescar();
    },
  }),
  'pedido-nuevo': d => formPedido(d.cid),
  'pedido-borrar': async (d, a) => { if (!confirmar(a)) return; await q(sb.from('pedidos').delete().eq('id', d.id)); aviso('Pedido borrado'); await ui.refrescar({ tareas: true }); },
  'interaccion-borrar': async (d, a) => { if (!confirmar(a)) return; await q(sb.from('interacciones').delete().eq('id', d.id)); aviso('Interacción borrada'); await ui.refrescar(); },
  'persona-nueva': d => abrirModal(`<h2>Persona de contacto</h2><form class="grid">
      ${campo('nombre', 'Nombre', '', { req: true })}${campo('rol', 'Rol', '', { ph: 'Ej.: dueño, compras' })}
      ${campo('telefono', 'Teléfono', '', { tipo: 'tel', ph: '+549…' })}${campo('email', 'Mail', '', { tipo: 'email' })}
      ${botonesForm()}</form>`, {
    onSubmit: async o => { await q(sb.from('contactos').insert({ cliente_id: d.cid, ...o })); aviso('Contacto guardado'); await ui.refrescar(); },
  }),
  'persona-borrar': async (d, a) => { if (!confirmar(a)) return; await q(sb.from('contactos').delete().eq('id', d.id)); aviso('Contacto borrado'); await ui.refrescar(); },
  'archivo-abrir': d => abrirArchivo(d.nombre),
});
