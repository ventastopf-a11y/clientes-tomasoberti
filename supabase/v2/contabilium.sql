-- Cartera Mayorista v2 · carga de facturas desde Contabilium
-- Se corre DESPUÉS de schema.sql y calculos.sql. Se puede volver a correr.
--
-- Cómo funciona:
-- 1. La función del servidor (supabase/functions/sincronizar-contabilium) trae los comprobantes y los deja en
--    `comprobantes_pendientes` (con sus artículos en `items_pendientes`), tal como vienen.
-- 2. `pasar_comprobantes()` cruza cada comprobante con los clientes YA CARGADOS:
--      a) por el Id de Contabilium guardado en el cliente;
--      b) si el cliente todavía no tiene Id: por CUIT, o por nombre (mismo nombre aunque cambien el orden,
--         las mayúsculas, los acentos o el "S.R.L."; también sirve el "Facturar a:" de las notas).
--    Si hay más de un cliente posible, no adivina: queda para vincular a mano.
-- 3. Lo que cruza pasa a `pedidos` (origen 'contabilium') y reemplaza la compra equivalente cargada en la v1.
--    Lo que no cruza queda pendiente: nunca se crea un cliente nuevo.

-- ---------- tablas ----------
create table if not exists public.comprobantes_pendientes (
  id_comprobante text primary key,             -- Id del comprobante en Contabilium
  id_cliente_contabilium text not null,        -- IdCliente en Contabilium
  razon_social text not null default '',
  cuit text,
  numero text not null default '',
  tipo_fc text not null,                       -- tal como viene: FCA, FCB, NCB, NDA…
  fecha date not null,
  total_con_iva numeric(16, 2) not null,       -- como viene (sin signo)
  total_sin_iva numeric(16, 2),
  leido timestamptz not null default now()
);
create index if not exists comprobantes_pendientes_cliente_idx on public.comprobantes_pendientes (id_cliente_contabilium);

create table if not exists public.items_pendientes (
  id bigint generated always as identity primary key,
  id_comprobante text not null references public.comprobantes_pendientes (id_comprobante) on delete cascade,
  codigo text not null default '',
  concepto text not null default '',
  cantidad numeric(12, 2),
  precio_unitario numeric(16, 2),
  subtotal numeric(16, 2)
);
create index if not exists items_pendientes_comprobante_idx on public.items_pendientes (id_comprobante);

-- Clientes de Contabilium que no son de la cartera (consumidores finales, minoristas): sus comprobantes se descartan
create table if not exists public.contabilium_ignorados (
  id_cliente_contabilium text primary key,
  razon_social text not null default '',
  creado timestamptz not null default now()
);

-- ---------- auxiliares ----------
-- Clave para comparar nombres: minúsculas, sin acentos ni signos, sin S.A./S.R.L./S.A.S. y con las palabras ordenadas
create or replace function public.nombre_clave(p text) returns text language sql immutable as $$
  select coalesce(string_agg(distinct w, ' ' order by w), '')
  from regexp_split_to_table(
    regexp_replace(translate(lower(replace(coalesce(p, ''), '.', '')), 'áéíóúüñàèìòùâêîôû', 'aeiouunaeiouaeiou'), '[^a-z0-9]+', ' ', 'g'),
    ' ') as w
  where w <> '' and w not in ('sa', 'srl', 'sas', 'sh')
$$;
create or replace function public.solo_digitos(p text) returns text language sql immutable as $$
  select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '')
$$;
-- Facturas, notas de crédito y notas de débito. Cotizaciones, presupuestos y el resto no cuentan.
create or replace function public.es_venta_contabilium(p_tipo text) returns boolean language sql immutable as $$
  select coalesce(upper(p_tipo) ~ '^(FC|NC|ND)', false)
$$;
create or replace function public.tipo_legible(p_tipo text) returns text language sql immutable as $$
  select case upper(left(p_tipo, 2)) when 'FC' then 'Factura' when 'NC' then 'Nota de crédito' when 'ND' then 'Nota de débito' else p_tipo end
         || coalesce(' ' || nullif(upper(substr(p_tipo, 3, 1)), ''), '')
$$;
-- Nombres con los que se puede reconocer a cada cliente: su razón social y el "Facturar a:" de las notas
create or replace view public.v_nombres_cliente with (security_invoker = true) as
  select id as cliente_id, public.nombre_clave(razon_social) as clave from public.clientes
  union
  select id, public.nombre_clave(m[1]) from public.clientes, regexp_matches(notas, 'Facturar a: *([^\n]+)', 'g') as m
  where m[1] !~* '^no se factura';

-- De una lista de comprobantes (Id de cliente, nombre y CUIT, en el mismo orden), devuelve los Id de cliente que son
-- o pueden ser de la cartera. La función del servidor pide el detalle de artículos solo de esos.
create or replace function public.de_la_cartera(p_ids text[], p_nombres text[], p_cuits text[]) returns text[]
language sql stable security invoker set search_path = public as $$
  select coalesce(array_agg(distinct u.i), '{}')
  from unnest(p_ids, p_nombres, p_cuits) as u(i, n, c)
  where exists (select 1 from clientes x where x.id_contabilium = u.i)
     or exists (select 1 from v_nombres_cliente v join clientes x on x.id = v.cliente_id
                where x.id_contabilium is null and v.clave <> '' and v.clave = nombre_clave(u.n))
     or (solo_digitos(u.c) is not null and exists (select 1 from clientes x where x.id_contabilium is null and solo_digitos(x.cuit) = solo_digitos(u.c)))
$$;

-- ---------- pasar los comprobantes pendientes a pedidos ----------
create or replace function public.pasar_comprobantes()
returns table (pedidos_nuevos integer, clientes_vinculados integer, v1_reemplazados integer, clientes_sin_cruce integer)
language plpgsql security invoker set search_path = public as $$
declare n_ped integer := 0; n_vin integer := 0; n_v1 integer := 0;
begin
  -- descartar lo que no es venta, lo de clientes ignorados y lo que ya está cargado
  delete from comprobantes_pendientes p
  where not es_venta_contabilium(p.tipo_fc)
     or exists (select 1 from contabilium_ignorados i where i.id_cliente_contabilium = p.id_cliente_contabilium)
     or exists (select 1 from pedidos x where x.id_comprobante_contabilium = p.id_comprobante);

  -- vincular solos los clientes que se reconocen sin dudas (un solo candidato de cada lado)
  with nuevos as (
    select distinct on (id_cliente_contabilium) id_cliente_contabilium, razon_social, cuit
    from comprobantes_pendientes p
    where not exists (select 1 from clientes c where c.id_contabilium = p.id_cliente_contabilium)
    order by id_cliente_contabilium, fecha desc
  ),
  candidatos as (
    select distinct n.id_cliente_contabilium, c.id as cliente_id, n.cuit
    from nuevos n join clientes c on c.id_contabilium is null
    where (solo_digitos(n.cuit) is not null and solo_digitos(c.cuit) = solo_digitos(n.cuit))
       or exists (select 1 from v_nombres_cliente v where v.cliente_id = c.id and v.clave <> '' and v.clave = nombre_clave(n.razon_social))
  ),
  seguros as (
    select * from candidatos k
    where (select count(*) from candidatos k2 where k2.id_cliente_contabilium = k.id_cliente_contabilium) = 1
      and (select count(*) from candidatos k3 where k3.cliente_id = k.cliente_id) = 1
  )
  update clientes c set id_contabilium = s.id_cliente_contabilium, cuit = coalesce(c.cuit, s.cuit)
  from seguros s where c.id = s.cliente_id;
  get diagnostics n_vin = row_count;

  -- pasar a pedidos lo de clientes vinculados (las notas de crédito restan)
  with movidos as (
    insert into pedidos (cliente_id, id_comprobante_contabilium, numero, tipo_fc, fecha, total_con_iva, total_sin_iva, unidades, origen)
    select c.id, p.id_comprobante, p.numero, tipo_legible(p.tipo_fc), p.fecha,
           case when upper(p.tipo_fc) like 'NC%' then -abs(p.total_con_iva) else abs(p.total_con_iva) end,
           case when upper(p.tipo_fc) like 'NC%' then -abs(p.total_sin_iva) else abs(p.total_sin_iva) end,
           (case when upper(p.tipo_fc) like 'NC%' then -1 else 1 end)
             * coalesce((select sum(abs(i.cantidad)) from items_pendientes i where i.id_comprobante = p.id_comprobante), 0),
           'contabilium'
    from comprobantes_pendientes p join clientes c on c.id_contabilium = p.id_cliente_contabilium
    on conflict (id_comprobante_contabilium) do nothing
    returning id, id_comprobante_contabilium
  ), con_items as (
    insert into pedido_items (pedido_id, codigo, concepto, cantidad, precio_unitario, subtotal)
    select m.id, i.codigo, i.concepto, i.cantidad, i.precio_unitario, i.subtotal
    from movidos m join items_pendientes i on i.id_comprobante = m.id_comprobante_contabilium
    returning 1
  )
  select count(*) into n_ped from movidos;

  -- completar el CUIT de los clientes vinculados que no lo tenían
  update clientes c set cuit = x.cuit
  from (select distinct on (id_cliente_contabilium) id_cliente_contabilium, cuit from comprobantes_pendientes where cuit is not null) x
  where c.id_contabilium = x.id_cliente_contabilium and c.cuit is null;

  delete from comprobantes_pendientes p
  where exists (select 1 from pedidos x where x.id_comprobante_contabilium = p.id_comprobante);

  -- reemplazar las compras de la v1 que ya llegaron de Contabilium:
  -- mismo cliente, mismo total (diferencia menor a $1) y fecha con hasta 3 días de diferencia. Cada una se usa una sola vez.
  with pares as (
    select v.id as v1_id, k.id as cb_id,
           row_number() over (partition by v.id order by abs(v.fecha - k.fecha), k.id) as rv,
           row_number() over (partition by k.id order by abs(v.fecha - k.fecha), v.id) as rk
    from pedidos v join pedidos k on k.cliente_id = v.cliente_id and k.origen = 'contabilium'
    where v.origen = 'v1' and abs(v.fecha - k.fecha) <= 3 and abs(v.total_con_iva - k.total_con_iva) < 1
  )
  delete from pedidos v using pares p where v.id = p.v1_id and p.rv = 1 and p.rk = 1;
  get diagnostics n_v1 = row_count;

  return query select n_ped, n_vin, n_v1, (select count(distinct id_cliente_contabilium)::integer from comprobantes_pendientes);
end $$;

-- ---------- lo que quedó sin cruzar, con una sugerencia de cliente ----------
create or replace view public.v_contabilium_sin_cruce with (security_invoker = true) as
with g as (
  select id_cliente_contabilium, (array_agg(razon_social order by fecha desc))[1] as razon_social, max(cuit) as cuit,
         count(*) as comprobantes,
         sum(case when upper(tipo_fc) like 'NC%' then -abs(total_con_iva) else abs(total_con_iva) end) as total,
         max(fecha) as ultima_fecha
  from public.comprobantes_pendientes group by id_cliente_contabilium
)
select g.*, s.cliente_id as sugerido_id, s.razon_social as sugerido_nombre
from g left join lateral (
  -- el cliente sin vincular que comparte más palabras del nombre (al menos 2)
  select c.id as cliente_id, c.razon_social, count(*) as comunes
  from public.clientes c
  cross join lateral regexp_split_to_table(public.nombre_clave(c.razon_social), ' ') w
  where c.id_contabilium is null and length(w) >= 3
    and w = any (regexp_split_to_array(public.nombre_clave(g.razon_social), ' '))
  group by c.id, c.razon_social having count(*) >= 2
  order by count(*) desc, c.razon_social limit 1
) s on true;

-- ---------- acciones desde la app ----------
-- Vincular a mano un cliente de Contabilium con uno de la cartera; pasa enseguida sus comprobantes pendientes
create or replace function public.vincular_contabilium(p_id_contabilium text, p_cliente_id text)
returns table (pedidos_nuevos integer, clientes_vinculados integer, v1_reemplazados integer, clientes_sin_cruce integer)
language plpgsql security invoker set search_path = public as $$
begin
  if exists (select 1 from clientes where id = p_cliente_id and id_contabilium is not null and id_contabilium <> p_id_contabilium) then
    raise exception 'Ese cliente ya está vinculado con otro cliente de Contabilium';
  end if;
  update clientes set id_contabilium = p_id_contabilium,
         cuit = coalesce(cuit, (select max(cuit) from comprobantes_pendientes where id_cliente_contabilium = p_id_contabilium))
  where id = p_cliente_id;
  if not found then raise exception 'No existe el cliente'; end if;
  return query select * from pasar_comprobantes();
end $$;

-- Marcar un cliente de Contabilium como "no es de la cartera": se descartan sus comprobantes, hoy y en adelante
create or replace function public.ignorar_contabilium(p_id_contabilium text) returns void
language sql security invoker set search_path = public as $$
  insert into contabilium_ignorados (id_cliente_contabilium, razon_social)
  select p_id_contabilium, coalesce((select max(razon_social) from comprobantes_pendientes where id_cliente_contabilium = p_id_contabilium), '')
  on conflict do nothing;
  delete from comprobantes_pendientes where id_cliente_contabilium = p_id_contabilium;
$$;

-- ---------- seguridad: igual que el resto, solo los usuarios de `permitidos` ----------
do $$
declare t text;
begin
  foreach t in array array['comprobantes_pendientes', 'items_pendientes', 'contabilium_ignorados'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists equipo on public.%I', t);
    execute format('create policy equipo on public.%I for all to authenticated using (public.es_permitido()) with check (public.es_permitido())', t);
  end loop;
end $$;
grant select, insert, update, delete on public.comprobantes_pendientes, public.items_pendientes, public.contabilium_ignorados to authenticated;
grant usage on sequence public.items_pendientes_id_seq to authenticated;
grant select on public.v_contabilium_sin_cruce, public.v_nombres_cliente to authenticated;
revoke all on public.comprobantes_pendientes, public.items_pendientes, public.contabilium_ignorados, public.v_contabilium_sin_cruce, public.v_nombres_cliente from anon;
grant execute on function public.pasar_comprobantes(), public.vincular_contabilium(text, text), public.ignorar_contabilium(text), public.de_la_cartera(text[], text[], text[]) to authenticated;
revoke execute on function public.pasar_comprobantes(), public.vincular_contabilium(text, text), public.ignorar_contabilium(text), public.de_la_cartera(text[], text[], text[]) from anon, public;
