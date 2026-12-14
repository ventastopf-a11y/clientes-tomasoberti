// Sección "Reporte del mes" de Ajustes: clientes que compraron en lo que va del mes,
// si llegaron al mínimo mayorista y cuánto hacía que no compraban. Se descarga en Excel.
(() => {
  'use strict';
  let A = null; // ayudantes de la app: { clientes, cfg, hoy, esc, fd, money, toast, card, loadXlsx, descargar }
  const $ = s => document.querySelector(s);
  const esMayorista = p => !p.t || p.t === 'mayorista';
  const monto = p => Number(p.m) || 0;

  // la misma fecha n meses antes (el 31/05 menos 3 meses da 28/02 o 29/02)
  function mesesAntes(f, n) {
    const [y, m, d] = f.split('-').map(Number);
    const x = new Date(Date.UTC(y, m - 1 - n, 1));
    const ultimo = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
    x.setUTCDate(Math.min(d, ultimo));
    return x.toISOString().slice(0, 10);
  }
  const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

  const GRUPOS = ['Más de 6 meses sin comprar', 'De 3 a 6 meses sin comprar', 'Compraba seguido', 'Primera compra'];

  // hoy: AAAA-MM-DD. minimo: compra mínima mayorista del mes (parámetro de la cartera).
  function calcular(clientes, hoy, minimo) {
    const ini = hoy.slice(0, 7) + '-01';
    const filas = [];
    for (const [id, c] of clientes) {
      const compras = (c.compras || []).filter(p => p && p.f && p.m != null);
      const delMes = compras.filter(p => p.f >= ini && p.f <= hoy);
      if (!delMes.length) continue;
      const primera = delMes.map(p => p.f).sort()[0];
      const anterior = compras.filter(p => p.f < ini).map(p => p.f).sort().pop() || null;
      const grupo = !anterior ? GRUPOS[3] : anterior <= mesesAntes(primera, 6) ? GRUPOS[0] : anterior <= mesesAntes(primera, 3) ? GRUPOS[1] : GRUPOS[2];
      const mayorista = delMes.filter(esMayorista).reduce((s, p) => s + monto(p), 0);
      filas.push({ id, nombre: c.nombre || id, compras: delMes.length, total: delMes.reduce((s, p) => s + monto(p), 0), mayorista,
        llego: mayorista >= minimo, anterior, diasSin: anterior ? diasEntre(anterior, primera) : null, grupo });
    }
    filas.sort((a, b) => b.total - a.total);
    const resumen = (nombre, L) => ({ nombre, clientes: L.length, llegaron: L.filter(x => x.llego).length, noLlegaron: L.filter(x => !x.llego).length, total: L.reduce((s, x) => s + x.total, 0),
      nombresSi: L.filter(x => x.llego).map(x => x.nombre), nombresNo: L.filter(x => !x.llego).map(x => x.nombre) });
    const de = g => filas.filter(x => x.grupo === g);
    return {
      desde: ini, hasta: hoy, minimo, filas,
      resumen: [
        resumen('Clientes con compras en el mes', filas),
        resumen('Volvieron después de más de 3 meses sin comprar', filas.filter(x => x.grupo === GRUPOS[0] || x.grupo === GRUPOS[1])),
        resumen('  · más de 6 meses', de(GRUPOS[0])),
        resumen('  · de 3 a 6 meses', de(GRUPOS[1])),
        resumen('Compraban seguido (menos de 3 meses)', de(GRUPOS[2])),
        resumen('Primera compra', de(GRUPOS[3])),
      ],
    };
  }

  async function descargarExcel() {
    const r = calcular(A.clientes, A.hoy, Number(A.cfg.minimo) || 0);
    const XLSX = await A.loadXlsx();
    const tope = 'Llegaron al mínimo (' + A.money(r.minimo) + ')';
    const res = r.resumen.map(x => ({ Concepto: x.nombre, Clientes: x.clientes, [tope]: x.llegaron, 'No llegaron': x.noLlegaron, 'Monto del mes': x.total,
      'Llegaron al mínimo: nombres': x.nombresSi.join(', '), 'No llegaron: nombres': x.nombresNo.join(', ') }));
    res.unshift({ Concepto: `Del ${A.fd(r.desde)} al ${A.fd(r.hasta)}` });
    const cli = r.filas.map(x => ({ Cliente: x.nombre, 'Compras en el mes': x.compras, 'Monto del mes': x.total, 'Monto mayorista': x.mayorista,
      'Llegó al mínimo': x.llego ? 'Sí' : 'No', 'Compra anterior': x.anterior ? A.fd(x.anterior) : '', 'Días sin comprar antes': x.diasSin ?? '', Grupo: x.grupo }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(res), 'Resumen');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cli.length ? cli : [{ '': 'Ningún cliente compró este mes' }]), 'Clientes');
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    A.descargar(`reporte-${r.hasta.slice(0, 7)}.xlsx`, new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  }

  function dibujar() {
    const z = $('#rep-zona'); if (!z || !A) return;
    const r = calcular(A.clientes, A.hoy, Number(A.cfg.minimo) || 0), [t, mas3, mas6, de3a6] = r.resumen;
    z.innerHTML = A.card('Reporte del mes', `Del ${A.fd(r.desde)} al ${A.fd(r.hasta)}`, `<div class="card-b" style="display:grid;gap:10px">
      <p class="sub" style="margin:0"><b>${t.clientes}</b> clientes compraron este mes: <b>${t.llegaron}</b> llegaron al mínimo de ${A.esc(A.money(r.minimo))} y <b>${t.noLlegaron}</b> no.
      <b>${mas3.clientes}</b> volvieron después de más de 3 meses sin comprar (${mas6.clientes} de más de 6 meses y ${de3a6.clientes} de 3 a 6).</p>
      <div class="chips"><button class="btn primary" id="rep-xlsx">Descargar reporte del mes (Excel)</button></div></div>`);
  }

  document.addEventListener('click', e => {
    if (!e.target.closest || !e.target.closest('#rep-xlsx')) return;
    descargarExcel().catch(() => A.toast('No se pudo armar el Excel. Revisá la conexión y probá de nuevo.', true));
  });

  window.ReporteMes = { calcular, montar(ayudantes) { A = ayudantes; dibujar(); } };
})();
