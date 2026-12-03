-- Cartera Mayorista v2 · lo que se calcula (nunca se carga a mano)
-- Se corre DESPUÉS de supabase/v2/schema.sql. Se puede volver a correr: todo se reemplaza.
--
-- Vistas: v_ventanas, v_estado_cliente, v_indicadores_cliente, v_categoria_abc, v_comparacion_anual.
-- Función: generar_tareas() crea y cierra las tareas automáticas (la llama la app al abrir y, más adelante, la tarea diaria).
-- Todos los números salen de la tabla `parametros`.

-- ---------- auxiliares ----------
-- Hoy en Argentina. Para pruebas se puede fijar la fecha con: set crm.hoy = '2026-12-03';
create or replace function public.hoy() returns date language sql stable as $$
  select coalesce(nullif(current_setting('crm.hoy', true), '')::date, (now() at time zone 'America/Argentina/Buenos_Aires')::date)
$$;
create or replace function public.param(p_clave text) returns numeric language sql stable as $$
  select valor from public.parametros where clave = p_clave
$$;
-- nota de crédito: resta en todos los cálculos y no cuenta como pedido
create or replace function public.es_nc(p_tipo text) returns boolean language sql immutable as $$
  select coalesce(p_tipo ~* 'cr[eé]dito', false)
$$;

-- ---------- 4.2 ventanas del mínimo ----------
-- Recorre los pedidos de cada cliente por fecha: el que cae después del cierre de la ventana anterior abre una nueva.
-- Las notas de crédito restan en la ventana donde caen (y nunca abren una).
create or replace view public.v_ventanas with (security_invoker = true) as
with recursive
cfg as (select public.param('dias_ventana')::int as dv, public.param('monto_minimo') as minimo, public.hoy() as hoy),
p as (
  select cliente_id, fecha, total_con_iva, public.es_nc(tipo_fc) as nc,
         row_number() over (partition by cliente_id order by fecha, id) as n
  from public.pedidos
),
r as (
  select p.cliente_id, p.n, p.fecha, p.total_con_iva, p.nc, case when p.nc then null else p.fecha end as inicio
  from p where p.n = 1
  union all
  select p.cliente_id, p.n, p.fecha, p.total_con_iva, p.nc,
         case when r.inicio is not null and p.fecha <= r.inicio + cfg.dv then r.inicio
              when p.nc then r.inicio
              else p.fecha end
  from r join p on p.cliente_id = r.cliente_id and p.n = r.n + 1 cross join cfg
),
v as (
  select r.cliente_id, r.inicio, r.inicio + cfg.dv as cierre, sum(r.total_con_iva) as suma,
         count(*) filter (where not r.nc) as pedidos, cfg.minimo, cfg.hoy
  from r cross join cfg
  where r.inicio is not null and r.fecha <= r.inicio + cfg.dv
  group by r.cliente_id, r.inicio, cfg.dv, cfg.minimo, cfg.hoy
)
select cliente_id,
       row_number() over (partition by cliente_id order by inicio)::int as nro,
       inicio, cierre, suma, pedidos,
       greatest(minimo - suma, 0) as falta,
       case when suma >= minimo then 'cumplida' when hoy <= cierre then 'abierta' else 'no_cumplida' end as estado,
       case when suma < minimo and hoy <= cierre then cierre - hoy end as dias_quedan
from v;

-- ---------- 4.1 estado del cliente ----------
create or replace view public.v_estado_cliente with (security_invoker = true) as
select c.id as cliente_id, u.ultima_compra, public.hoy() - u.ultima_compra as dias_sin_comprar,
  case
    when c.estado_manual = 'perdido' and not (u.ultima_compra is not null and c.perdido_el is not null and u.ultima_compra > c.perdido_el) then 'perdido'
    when u.ultima_compra is null then case when c.estado_manual in ('prospecto', 'contactado', 'negociando') then c.estado_manual else 'prospecto' end
    when public.hoy() - u.ultima_compra <= public.param('dias_riesgo') then 'activo'
    when public.hoy() - u.ultima_compra <= public.param('dias_inactivo') then 'en_riesgo'
    else 'inactivo'
  end as estado,
  -- alta: el primer pedido tiene que llegar al mínimo por sí solo
  a.fecha as primer_pedido, a.total_con_iva as primer_pedido_monto, a.total_con_iva >= public.param('monto_minimo') as alta_cumple
from public.clientes c
left join lateral (select max(p.fecha) as ultima_compra from public.pedidos p where p.cliente_id = c.id and not public.es_nc(p.tipo_fc)) u on true
left join lateral (select p.fecha, p.total_con_iva from public.pedidos p where p.cliente_id = c.id and not public.es_nc(p.tipo_fc) order by p.fecha, p.id limit 1) a on true;

-- ---------- 4.5 indicadores por cliente (año en curso) ----------
create or replace view public.v_indicadores_cliente with (security_invoker = true) as
with h as (select public.hoy() as hoy, date_trunc('year', public.hoy())::date as ene1)
select c.id as cliente_id,
  max(p.fecha) filter (where not public.es_nc(p.tipo_fc)) as ultima_compra,
  coalesce(sum(p.total_con_iva) filter (where p.fecha between h.ene1 and h.hoy), 0) as total_anio,
  count(*) filter (where p.fecha between h.ene1 and h.hoy and not public.es_nc(p.tipo_fc)) as pedidos_anio,
  round(sum(p.total_con_iva) filter (where p.fecha between h.ene1 and h.hoy)
        / nullif(count(*) filter (where p.fecha between h.ene1 and h.hoy and not public.es_nc(p.tipo_fc)), 0)) as ticket_promedio,
  round((max(p.fecha) filter (where not public.es_nc(p.tipo_fc)) - min(p.fecha) filter (where not public.es_nc(p.tipo_fc)))::numeric
        / nullif(count(*) filter (where not public.es_nc(p.tipo_fc)) - 1, 0)) as dias_entre_compras,
  coalesce(sum(p.unidades) filter (where p.fecha between h.ene1 and h.hoy), 0) as unidades_anio,
  coalesce(sum(p.total_con_iva) filter (where p.fecha > h.hoy - 365 and p.fecha <= h.hoy), 0) as total_12m
from public.clientes c cross join h
left join public.pedidos p on p.cliente_id = c.id
group by c.id;

-- ---------- 4.4 categoría A/B/C (12 meses móviles, por porcentajes) ----------
create or replace view public.v_categoria_abc with (security_invoker = true) as
with r as (
  select cliente_id, total_12m,
         row_number() over (order by total_12m desc, cliente_id) as puesto,
         count(*) over () as n
  from public.v_indicadores_cliente where total_12m > 0
)
select cliente_id, total_12m, puesto,
  case when puesto <= round(n * public.param('corte_a') / 100) then 'A'
       when puesto <= round(n * public.param('corte_b') / 100) then 'B'
       else 'C' end as categoria
from r;

-- ---------- 4.6 comparación entre años: acumulado del año vs. mismo período del año anterior ----------
-- Una fila por cliente y una fila de total (cliente_id vacío).
create or replace view public.v_comparacion_anual with (security_invoker = true) as
with f as (
  select date_trunc('year', public.hoy())::date as desde, public.hoy() as hasta,
         (date_trunc('year', public.hoy()) - interval '1 year')::date as desde_ant, (public.hoy() - interval '1 year')::date as hasta_ant
),
t as (
  select p.cliente_id,
    coalesce(sum(p.total_con_iva) filter (where p.fecha between f.desde and f.hasta), 0) as monto_actual,
    count(*) filter (where p.fecha between f.desde and f.hasta and not public.es_nc(p.tipo_fc)) as pedidos_actual,
    coalesce(sum(p.unidades) filter (where p.fecha between f.desde and f.hasta), 0) as unidades_actual,
    coalesce(sum(p.total_con_iva) filter (where p.fecha between f.desde_ant and f.hasta_ant), 0) as monto_anterior,
    count(*) filter (where p.fecha between f.desde_ant and f.hasta_ant and not public.es_nc(p.tipo_fc)) as pedidos_anterior,
    coalesce(sum(p.unidades) filter (where p.fecha between f.desde_ant and f.hasta_ant), 0) as unidades_anterior
  from public.pedidos p cross join f
  where p.fecha between f.desde_ant and f.hasta
  group by grouping sets ((p.cliente_id), ())
)
select t.*, f.desde, f.hasta, f.desde_ant, f.hasta_ant,
  round((monto_actual - monto_anterior) / nullif(monto_anterior, 0), 4) as var_monto,
  round((pedidos_actual - pedidos_anterior)::numeric / nullif(pedidos_anterior, 0), 4) as var_pedidos,
  round((unidades_actual - unidades_anterior) / nullif(unidades_anterior, 0), 4) as var_unidades
from t cross join f;

-- ---------- 4.3 tareas automáticas ----------
-- Una sola pendiente por cliente y por origen (lo asegura el índice tareas_una_auto_pendiente).
-- Las que se cierran solas quedan con usuario = 'automático'. Las manuales no se tocan.
create or replace function public.generar_tareas() returns table (creadas integer, cerradas integer)
language plpgsql security invoker set search_path = public as $$
declare n integer; c integer := 0; x integer := 0;
begin
  -- de estado: si el cliente cambió de estado, se cierra la pendiente del estado anterior
  update tareas t set hecha = true, hecha_el = hoy(), usuario = 'automático'
  from v_estado_cliente e
  where t.cliente_id = e.cliente_id and t.origen = 'estado' and not t.hecha and t.estado_ref is distinct from e.estado;
  get diagnostics n = row_count; x := x + n;

  -- de estado: crear la que falte.
  -- · la última se marcó hecha y sigue en el mismo estado → se repite desde el día en que se hizo
  -- · el cliente nunca tuvo tarea de estado (la primera vez) → desde el último contacto (interacción o compra), si hay
  -- · si no (cambió de estado) → hoy + plazo
  insert into tareas (cliente_id, accion, vence, origen, estado_ref, usuario)
  select e.cliente_id, s.accion_sugerida,
         case when u.hecha and u.estado_ref = e.estado and u.usuario <> 'automático' and u.hecha_el is not null
                then u.hecha_el + s.plazo_dias
              when u.estado_ref is null and greatest(k.ultimo, e.ultima_compra) is not null
                then greatest(k.ultimo, e.ultima_compra) + s.plazo_dias
              else hoy() + s.plazo_dias end,
         'estado', e.estado, 'automático'
  from v_estado_cliente e
  join estados s on s.estado = e.estado
  left join lateral (select max(i.fecha) as ultimo from interacciones i where i.cliente_id = e.cliente_id) k on true
  left join lateral (
    select t.hecha, t.hecha_el, t.estado_ref, t.usuario from tareas t
    where t.cliente_id = e.cliente_id and t.origen = 'estado'
    order by coalesce(t.hecha_el, t.creado::date) desc, t.creado desc limit 1
  ) u on true
  where not exists (select 1 from tareas t where t.cliente_id = e.cliente_id and t.origen = 'estado' and not t.hecha)
  on conflict do nothing;
  get diagnostics n = row_count; c := c + n;

  -- de ventana: se cierra si el cliente ya no tiene ventana abierta (la cumplió o venció)
  update tareas t set hecha = true, hecha_el = hoy(), usuario = 'automático'
  where t.origen = 'ventana' and not t.hecha
    and not exists (select 1 from v_ventanas v where v.cliente_id = t.cliente_id and v.estado = 'abierta');
  get diagnostics n = row_count; x := x + n;

  -- de ventana: abierta a dias_aviso_ventana o menos del cierre (una sola vez por ventana)
  insert into tareas (cliente_id, accion, vence, origen, usuario)
  select v.cliente_id, 'Completar el mínimo: faltan $' || replace(to_char(round(v.falta), 'FM999,999,999,990'), ',', '.'), v.cierre, 'ventana', 'automático'
  from v_ventanas v
  where v.estado = 'abierta' and v.dias_quedan <= param('dias_aviso_ventana')
    and not exists (select 1 from tareas t where t.cliente_id = v.cliente_id and t.origen = 'ventana' and t.vence = v.cierre)
  on conflict do nothing;
  get diagnostics n = row_count; c := c + n;

  return query select c, x;
end $$;

-- ---------- permisos ----------
grant execute on function public.hoy(), public.param(text), public.es_nc(text), public.generar_tareas() to authenticated;
grant select on public.v_ventanas, public.v_estado_cliente, public.v_indicadores_cliente, public.v_categoria_abc, public.v_comparacion_anual to authenticated;
revoke all on public.v_ventanas, public.v_estado_cliente, public.v_indicadores_cliente, public.v_categoria_abc, public.v_comparacion_anual from anon;
revoke execute on function public.generar_tareas() from anon, public;
