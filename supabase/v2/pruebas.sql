-- Pruebas de los cálculos de la v2 con los ejemplos del modelo lógico.
-- Corren dentro de una transacción que se deshace al final: no dejan nada en la base.
-- Uso (base de prueba): psql -v ON_ERROR_STOP=1 -f supabase/v2/schema.sql -f supabase/v2/calculos.sql -f supabase/v2/pruebas.sql
begin;
create temp table resultados (prueba text, ok boolean, detalle text) on commit drop;
create function pg_temp.igual(p_prueba text, p_real anyelement, p_esperado anyelement) returns void language sql as $$
  insert into resultados values (p_prueba, p_real is not distinct from p_esperado, format('esperado %s, obtenido %s', p_esperado, p_real));
$$;

insert into clientes (id, razon_social, estado_manual, perdido_el) values
  ('t-ej', 'Ejemplo del documento', null, null),
  ('t-60', 'Compró hace 60 días', null, null), ('t-61', 'Compró hace 61 días', null, null),
  ('t-90', 'Compró hace 90 días', null, null), ('t-91', 'Compró hace 91 días', null, null),
  ('t-pro', 'Prospecto sin estado', null, null), ('t-neg', 'Negociando', 'negociando', null),
  ('t-per', 'Perdido', 'perdido', '2026-10-01'), ('t-vue', 'Perdido que volvió', 'perdido', '2026-10-01'),
  ('t-nc', 'Con nota de crédito', null, null), ('t-alta', 'Alta corta', null, null);

-- ---------- ventanas: el ejemplo del documento ----------
insert into pedidos (id, cliente_id, fecha, total_con_iva, unidades) values
  ('t1', 't-ej', '2026-03-01', 600000, 6), ('t2', 't-ej', '2026-03-20', 500000, 5), ('t3', 't-ej', '2026-05-15', 700000, 7);
set crm.hoy = '2026-03-05';
delete from pedidos where id in ('t2', 't3');
select pg_temp.igual('05/03: ventana 1 abierta, faltan 400.000, cierra 31/03',
  (select estado || ' ' || falta::bigint || ' ' || cierre from v_ventanas where cliente_id = 't-ej'), 'abierta 400000 2026-03-31');
insert into pedidos (id, cliente_id, fecha, total_con_iva, unidades) values ('t2', 't-ej', '2026-03-20', 500000, 5), ('t3', 't-ej', '2026-05-15', 700000, 7);
set crm.hoy = '2026-06-14';
select pg_temp.igual('ventana 1 cumplida con 1.100.000', (select estado || ' ' || suma::bigint from v_ventanas where cliente_id = 't-ej' and nro = 1), 'cumplida 1100000');
select pg_temp.igual('ventana 2 del 15/05 al 14/06', (select inicio || ' ' || cierre from v_ventanas where cliente_id = 't-ej' and nro = 2), '2026-05-15 2026-06-14');
select pg_temp.igual('14/06 (último día): sigue abierta', (select estado from v_ventanas where cliente_id = 't-ej' and nro = 2), 'abierta');
set crm.hoy = '2026-06-15';
select pg_temp.igual('15/06: no cumplida', (select estado from v_ventanas where cliente_id = 't-ej' and nro = 2), 'no_cumplida');
insert into pedidos (id, cliente_id, fecha, total_con_iva) values ('t4', 't-ej', '2026-08-01', 300000);
set crm.hoy = '2026-08-02';
select pg_temp.igual('vuelve después: ventana nueva abierta', (select estado from v_ventanas where cliente_id = 't-ej' and nro = 3), 'abierta');
insert into pedidos (id, cliente_id, fecha, total_con_iva, tipo_fc) values
  ('n1', 't-nc', '2026-03-01', 1100000, 'Factura'), ('n2', 't-nc', '2026-03-10', -200000, 'Nota de crédito');
select pg_temp.igual('la nota de crédito resta en su ventana', (select estado || ' ' || suma::bigint from v_ventanas where cliente_id = 't-nc'), 'no_cumplida 900000');

-- ---------- estado ----------
set crm.hoy = '2026-12-03';
insert into pedidos (id, cliente_id, fecha, total_con_iva) values
  ('d60', 't-60', '2026-10-04', 1), ('d61', 't-61', '2026-10-03', 1), ('d90', 't-90', '2026-09-04', 1), ('d91', 't-91', '2026-09-03', 1),
  ('dp', 't-per', '2026-05-01', 1), ('dv', 't-vue', '2026-11-20', 1);
insert into pedidos (id, cliente_id, fecha, total_con_iva, tipo_fc) values ('n3', 't-nc', '2026-11-20', -1, 'Nota de crédito');
select pg_temp.igual('60 días → activo', (select estado from v_estado_cliente where cliente_id = 't-60'), 'activo');
select pg_temp.igual('61 días → en riesgo', (select estado from v_estado_cliente where cliente_id = 't-61'), 'en_riesgo');
select pg_temp.igual('90 días → en riesgo', (select estado from v_estado_cliente where cliente_id = 't-90'), 'en_riesgo');
select pg_temp.igual('91 días → inactivo', (select estado from v_estado_cliente where cliente_id = 't-91'), 'inactivo');
select pg_temp.igual('sin pedidos ni estado → prospecto', (select estado from v_estado_cliente where cliente_id = 't-pro'), 'prospecto');
select pg_temp.igual('sin pedidos, negociando', (select estado from v_estado_cliente where cliente_id = 't-neg'), 'negociando');
select pg_temp.igual('perdido sin compra posterior', (select estado from v_estado_cliente where cliente_id = 't-per'), 'perdido');
select pg_temp.igual('perdido que vuelve a comprar → activo', (select estado from v_estado_cliente where cliente_id = 't-vue'), 'activo');
select pg_temp.igual('la nota de crédito no cuenta como compra', (select ultima_compra::text from v_estado_cliente where cliente_id = 't-nc'), '2026-03-01');
insert into pedidos (id, cliente_id, fecha, total_con_iva) values ('a1', 't-alta', '2026-11-01', 600000), ('a2', 't-alta', '2026-11-02', 600000);
select pg_temp.igual('alta: primer pedido bajo el mínimo no cumple', (select alta_cumple from v_estado_cliente where cliente_id = 't-alta'), false);
select pg_temp.igual('alta: primer pedido de 1.100.000 cumple', (select alta_cumple from v_estado_cliente where cliente_id = 't-nc'), true);

-- ---------- indicadores ----------
insert into clientes (id, razon_social) values ('t-ind', 'Indicadores');
insert into pedidos (id, cliente_id, fecha, total_con_iva, unidades, tipo_fc) values
  ('i1', 't-ind', '2025-12-20', 500, 5, 'Factura'), ('i2', 't-ind', '2026-01-10', 1000, 10, 'Factura'),
  ('i3', 't-ind', '2026-02-09', 2000, 20, 'Factura'), ('i4', 't-ind', '2026-02-20', -500, -5, 'Nota de crédito');
set crm.hoy = '2026-03-01';
select pg_temp.igual('indicadores del año', (select concat_ws(' ', total_anio::bigint, pedidos_anio, ticket_promedio::bigint, unidades_anio::bigint, ultima_compra, dias_entre_compras) from v_indicadores_cliente where cliente_id = 't-ind'),
  '2500 2 1250 25 2026-02-09 26');

-- ---------- comparación entre años ----------
insert into clientes (id, razon_social) values ('t-cmp', 'Comparación');
insert into pedidos (id, cliente_id, fecha, total_con_iva, unidades) values
  ('c1', 't-cmp', '2025-02-01', 100, 1), ('c2', 't-cmp', '2025-06-01', 999, 9), ('c3', 't-cmp', '2026-02-01', 150, 3);
select pg_temp.igual('mismo período del año anterior (+50% monto, +200% unidades)',
  (select concat_ws(' ', monto_anterior::bigint, monto_actual::bigint, var_monto, var_unidades) from v_comparacion_anual where cliente_id = 't-cmp'), '100 150 0.5000 2.0000');
select pg_temp.igual('hay una fila de total', (select count(*) from v_comparacion_anual where cliente_id is null)::int, 1);

-- ---------- categorías: 80 clientes → 16 A, 24 B, 40 C ----------
delete from pedidos; delete from clientes;
insert into clientes (id, razon_social) select 'k' || i, 'Cliente ' || i from generate_series(1, 81) i;
insert into pedidos (id, cliente_id, fecha, total_con_iva) select 'pk' || i, 'k' || i, '2026-02-01', i * 1000 from generate_series(1, 80) i;
select pg_temp.igual('80 clientes → 16 A, 24 B, 40 C',
  (select string_agg(categoria || count, ' ' order by categoria) from (select categoria, count(*) from v_categoria_abc group by categoria) x), 'A16 B24 C40');
select pg_temp.igual('el que más compra es A', (select categoria from v_categoria_abc where cliente_id = 'k80'), 'A');
select pg_temp.igual('sin compras no tiene categoría', (select count(*) from v_categoria_abc where cliente_id = 'k81')::int, 0);

-- ---------- tareas automáticas ----------
delete from pedidos; delete from clientes;
set crm.hoy = '2026-12-03';
insert into clientes (id, razon_social) values ('ta', 'Activo'), ('tv', 'Con ventana'), ('ti', 'Con interacción'), ('tn', 'Prospecto nuevo');
insert into pedidos (id, cliente_id, fecha, total_con_iva) values ('pa', 'ta', '2026-11-20', 1500000), ('pv', 'tv', '2026-11-08', 400000), ('pi', 'ti', '2026-10-20', 1500000);
insert into interacciones (cliente_id, fecha, canal) values ('ti', '2026-11-25', 'WhatsApp'), ('ti', '2026-11-01', 'Llamado');
select generar_tareas();
select pg_temp.igual('primera vez: desde la última compra + 30', (select vence::text from tareas where cliente_id = 'ta' and origen = 'estado' and not hecha), '2026-12-20');
select pg_temp.igual('primera vez: desde el último contacto si es posterior a la compra', (select vence::text from tareas where cliente_id = 'ti' and origen = 'estado' and not hecha), '2026-12-25');
select pg_temp.igual('primera vez sin contacto ni compra: hoy + plazo', (select vence::text from tareas where cliente_id = 'tn' and origen = 'estado' and not hecha), '2026-12-10');
delete from clientes where id in ('ti', 'tn');
select pg_temp.igual('ventana a 5 días del cierre → tarea de ventana', (select accion || ' ' || vence from tareas where cliente_id = 'tv' and origen = 'ventana'), 'Completar el mínimo: faltan $600.000 2026-12-08');
select generar_tareas();
select pg_temp.igual('correr de nuevo no duplica', (select count(*) from tareas)::int, 3);
update tareas set hecha = true, hecha_el = '2026-12-01', usuario = 'pauli' where cliente_id = 'ta' and origen = 'estado';
select generar_tareas();
select pg_temp.igual('hecha y sigue activo → se repite desde que se hizo', (select vence::text from tareas where cliente_id = 'ta' and origen = 'estado' and not hecha), '2026-12-31');
set crm.hoy = '2027-01-25';
select generar_tareas();
select pg_temp.igual('pasa a en riesgo → se cierra la vieja (automático)', (select count(*) from tareas where cliente_id = 'ta' and estado_ref = 'activo' and not hecha)::int, 0);
select pg_temp.igual('… y se crea la nueva a 3 días', (select accion || ' ' || vence from tareas where cliente_id = 'ta' and origen = 'estado' and not hecha), 'Llamar para saber por qué no repuso y ofrecer una promo 2027-01-28');
select pg_temp.igual('la ventana venció → se cierra su tarea', (select hecha from tareas where cliente_id = 'tv' and origen = 'ventana'), true);
insert into tareas (cliente_id, accion, vence, origen) values ('ta', 'Llevar muestras', '2027-02-01', 'manual'), ('ta', 'Pasar precios', '2027-02-02', 'manual');
select generar_tareas();
select pg_temp.igual('las manuales no se tocan y pueden ser varias', (select count(*) from tareas where origen = 'manual' and not hecha)::int, 2);

-- ---------- resultado ----------
\echo
select case when ok then '✓ ' else '✗ ' end || prueba || case when ok then '' else ' → ' || detalle end as resultado from resultados;
select count(*) filter (where ok) || ' pruebas bien, ' || count(*) filter (where not ok) || ' mal' as total from resultados;
rollback;
