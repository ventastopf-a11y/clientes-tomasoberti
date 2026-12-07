-- Pruebas del cruce con Contabilium (supabase/v2/contabilium.sql). Se deshacen al final: no dejan nada en la base.
-- Uso (base de prueba): psql -v ON_ERROR_STOP=1 -f schema.sql -f calculos.sql -f contabilium.sql -f pruebas-contabilium.sql
begin;
create temp table resultados (prueba text, ok boolean, detalle text) on commit drop;
create function pg_temp.igual(p_prueba text, p_real anyelement, p_esperado anyelement) returns void language sql as $$
  insert into resultados values (p_prueba, p_real is not distinct from p_esperado, format('esperado %s, obtenido %s', p_esperado, p_real));
$$;
create function pg_temp.cbte(p_id text, p_cli text, p_nombre text, p_tipo text, p_fecha date, p_total numeric, p_cuit text default null) returns void language sql as $$
  insert into comprobantes_pendientes (id_comprobante, id_cliente_contabilium, razon_social, cuit, numero, tipo_fc, fecha, total_con_iva, total_sin_iva)
  values (p_id, p_cli, p_nombre, p_cuit, '0003-' || p_id, p_tipo, p_fecha, p_total, round(p_total / 1.21, 2));
$$;

-- ---------- nombres ----------
select pg_temp.igual('mismo nombre en otro orden, con acentos y mayúsculas',
  nombre_clave('De la Vega, Carlos Nicolás') = nombre_clave('DE LA VEGA CARLOS NICOLAS'), true);
select pg_temp.igual('S.R.L. y SRL dan igual', nombre_clave('Sawi Import & Export S.R.L.') = nombre_clave('SAWI IMPORT EXPORT SRL'), true);
select pg_temp.igual('nombres distintos no coinciden', nombre_clave('Gomez Daniel Alejandro') = nombre_clave('Gomez Carlos Jesus'), false);
select pg_temp.igual('tipos de comprobante', concat_ws(' | ', tipo_legible('FCA'), tipo_legible('NCB'), es_venta_contabilium('COT')::text, es_venta_contabilium('FCB')::text),
  'Factura A | Nota de crédito B | false | true');

-- ---------- clientes de la cartera ----------
insert into clientes (id, razon_social, notas, cuit, id_contabilium) values
  ('c-vega', 'DE LA VEGA CARLOS NICOLAS', '', null, null),
  ('c-cuit', 'Nombre distinto', '', '20-12345678-9', null),
  ('c-lazarte', 'LAZARTE CARINA', 'Facturar a: Dragon Tattoo S.A.S.', null, null),
  ('c-ya', 'Ya vinculado', '', null, '500'),
  ('c-gomez1', 'GOMEZ DANIEL', '', null, null), ('c-gomez2', 'Daniel Gómez', '', null, null),
  ('c-parcial', 'GIMENEZ FABIAN', '', null, null);
insert into pedidos (id, cliente_id, fecha, total_con_iva, origen) values
  ('v1-a', 'c-vega', '2026-11-02', 1048520, 'v1'),     -- la misma compra que llega de Contabilium (fecha 1 día después)
  ('v1-b', 'c-vega', '2026-08-11', 1044190, 'v1');     -- esta no llega: se queda

select pg_temp.igual('de la cartera: por nombre, por CUIT o ya vinculado; el consumidor final no',
  (select array_to_string(de_la_cartera(array['100', '200', '500', '700'], array['De la Vega, Carlos Nicolás', 'Otro', 'X', 'Consumidor Final'], array[null, '20123456789', null, null]), ',')), '100,200,500');
select pg_temp.cbte('1', '100', 'De la Vega, Carlos Nicolás', 'FCB', '2026-11-03', 1048520);
select pg_temp.cbte('2', '100', 'De la Vega, Carlos Nicolás', 'NCB', '2026-11-10', 48520);
select pg_temp.cbte('3', '100', 'De la Vega, Carlos Nicolás', 'COT', '2026-11-11', 999);
select pg_temp.cbte('4', '200', 'Otro nombre SA', 'FCA', '2026-11-05', 500000, '20123456789');
select pg_temp.cbte('5', '300', 'Dragon Tattoo SAS', 'FCA', '2026-11-06', 700000);
select pg_temp.cbte('6', '500', 'Ya vinculado SRL', 'FCB', '2026-11-07', 300000);
select pg_temp.cbte('7', '600', 'Gomez Daniel', 'FCB', '2026-11-08', 200000);
select pg_temp.cbte('8', '700', 'Consumidor Final', 'FCB', '2026-11-09', 15000);
select pg_temp.cbte('9', '800', 'Gimenez Fabian Alejandro', 'FCB', '2026-11-09', 400000);
insert into items_pendientes (id_comprobante, codigo, concepto, cantidad, precio_unitario, subtotal) values
  ('1', 'V-01', 'Tinta VICE 30ml', 20, 40000, 800000), ('1', 'A-02', 'Agujas', 10, 24852, 248520), ('2', 'V-01', 'Tinta VICE 30ml', 1, 48520, 48520);

create temp table r1 as select * from pasar_comprobantes();
select pg_temp.igual('resultado: pedidos, vinculados, v1 reemplazados, sin cruce',
  (select concat_ws(' ', pedidos_nuevos, clientes_vinculados, v1_reemplazados, clientes_sin_cruce) from r1), '5 3 1 3');
select pg_temp.igual('vinculado por nombre', (select id_contabilium from clientes where id = 'c-vega'), '100');
select pg_temp.igual('vinculado por CUIT', (select id_contabilium from clientes where id = 'c-cuit'), '200');
select pg_temp.igual('vinculado por "Facturar a"', (select id_contabilium from clientes where id = 'c-lazarte'), '300');
select pg_temp.igual('dos clientes posibles: no adivina', (select count(*) from clientes where id_contabilium = '600')::int, 0);
select pg_temp.igual('la factura entra con total, sin IVA, unidades y tipo',
  (select concat_ws(' ', tipo_fc, total_con_iva, total_sin_iva, unidades, origen) from pedidos where id_comprobante_contabilium = '1'),
  'Factura B 1048520.00 866545.45 30.00 contabilium');
select pg_temp.igual('con sus artículos', (select count(*) from pedido_items i join pedidos p on p.id = i.pedido_id where p.id_comprobante_contabilium = '1')::int, 2);
select pg_temp.igual('la nota de crédito entra en negativo', (select concat_ws(' ', tipo_fc, total_con_iva, unidades) from pedidos where id_comprobante_contabilium = '2'),
  'Nota de crédito B -48520.00 -1.00');
select pg_temp.igual('la cotización se descarta', (select count(*) from pedidos where id_comprobante_contabilium = '3')::int + (select count(*) from comprobantes_pendientes where id_comprobante = '3')::int, 0);
select pg_temp.igual('ya vinculado: entra directo', (select cliente_id from pedidos where id_comprobante_contabilium = '6'), 'c-ya');
select pg_temp.igual('la compra de la v1 que llegó se reemplaza; la otra queda', (select string_agg(id, ',' order by id) from pedidos where origen = 'v1'), 'v1-b');
select pg_temp.igual('nunca crea clientes', (select count(*) from clientes)::int, 7);
select pg_temp.igual('lo que no cruzó queda pendiente', (select string_agg(id_comprobante, ',' order by id_comprobante) from comprobantes_pendientes), '7,8,9');
select pg_temp.igual('sugerencia para el nombre parecido', (select sugerido_id from v_contabilium_sin_cruce where id_cliente_contabilium = '800'), 'c-parcial');
select pg_temp.igual('sin sugerencia para el consumidor final', (select sugerido_id from v_contabilium_sin_cruce where id_cliente_contabilium = '700'), null::text);

-- ---------- correr de nuevo no duplica ----------
select pg_temp.cbte('1', '100', 'De la Vega, Carlos Nicolás', 'FCB', '2026-11-03', 1048520);
select pasar_comprobantes();
select pg_temp.igual('volver a traer la misma factura no la duplica', (select count(*) from pedidos where id_comprobante_contabilium = '1')::int, 1);
select pg_temp.igual('… y no queda pendiente', (select count(*) from comprobantes_pendientes where id_comprobante = '1')::int, 0);

-- ---------- acciones a mano ----------
create temp table r2 as select * from vincular_contabilium('800', 'c-parcial');
select pg_temp.igual('vincular a mano pasa sus comprobantes', (select cliente_id from pedidos where id_comprobante_contabilium = '9'), 'c-parcial');
select pg_temp.igual('… y queda guardado el Id', (select id_contabilium from clientes where id = 'c-parcial'), '800');
select ignorar_contabilium('700');
select pg_temp.igual('ignorar descarta sus comprobantes', (select count(*) from comprobantes_pendientes where id_cliente_contabilium = '700')::int, 0);
select pg_temp.cbte('10', '700', 'Consumidor Final', 'FCB', '2026-11-20', 9000);
select pasar_comprobantes();
select pg_temp.igual('… también los que lleguen después', (select count(*) from comprobantes_pendientes where id_cliente_contabilium = '700')::int, 0);
do $$ begin perform vincular_contabilium('999', 'c-vega'); raise exception 'no debería llegar acá';
exception when others then if sqlerrm not like 'Ese cliente ya está vinculado%' then raise; end if; end $$;
insert into resultados values ('no deja vincular un cliente que ya tiene otro Id', true, '');

-- ---------- los cálculos ven las facturas nuevas ----------
set crm.hoy = '2026-11-20';
select pg_temp.igual('la ventana suma la factura y resta la nota de crédito',
  (select concat_ws(' ', estado, suma) from v_ventanas where cliente_id = 'c-vega' and inicio = '2026-11-03'), 'cumplida 1000000.00');

-- ---------- resultado ----------
\echo
select case when ok then '✓ ' else '✗ ' end || prueba || case when ok then '' else ' → ' || detalle end as resultado from resultados;
select count(*) filter (where ok) || ' pruebas bien, ' || count(*) filter (where not ok) || ' mal' as total from resultados;
rollback;
