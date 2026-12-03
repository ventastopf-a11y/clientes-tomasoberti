-- =====================================================================
-- CRM Mayoristas v2 · Tomás Oberti Supplies
-- Estructura completa de la base. Ver docs/modelo-logico-v2.md.
--
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar todo → Run.
-- Se puede volver a correr sin romper nada (no borra datos).
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Quién puede entrar
-- ---------------------------------------------------------------------
create table if not exists public.permitidos (
  email       text primary key,
  movimientos boolean not null default false  -- true = puede cargar movimientos de cuenta corriente
);

create or replace function public.es_permitido() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.permitidos p
                 where lower(p.email) = lower(auth.jwt() ->> 'email'));
$$;

create or replace function public.puede_movimientos() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.permitidos p
                 where lower(p.email) = lower(auth.jwt() ->> 'email') and p.movimientos);
$$;


-- ---------------------------------------------------------------------
-- 2. Reglas del negocio: parámetros y estados
-- ---------------------------------------------------------------------
create table if not exists public.parametros (
  clave       text primary key,
  valor       numeric not null,
  descripcion text not null default ''
);

insert into public.parametros (clave, valor, descripcion) values
  ('monto_minimo',       1000000, 'Mínimo mayorista, con IVA'),
  ('dias_ventana',       30,      'Días de cada ventana para llegar al mínimo'),
  ('dias_aviso_ventana', 7,       'Días antes del cierre de la ventana en que se avisa si falta plata'),
  ('dias_riesgo',        60,      'Días sin comprar a partir de los cuales pasa a En riesgo'),
  ('dias_inactivo',      90,      'Días sin comprar a partir de los cuales pasa a Inactivo'),
  ('corte_a',            20,      'Porcentaje de clientes en categoría A'),
  ('corte_b',            50,      'Porcentaje acumulado hasta el final de la categoría B (A + B)')
on conflict (clave) do nothing;

-- Lee un parámetro. Ejemplo: select public.param('monto_minimo');
create or replace function public.param(p_clave text) returns numeric
  language sql stable security definer set search_path = public as $$
  select valor from public.parametros where clave = p_clave;
$$;

create table if not exists public.estados (
  estado          text primary key,
  nombre          text not null,
  accion_sugerida text not null,
  plazo_dias      int  not null check (plazo_dias > 0),
  orden           int  not null
);

insert into public.estados (estado, nombre, accion_sugerida, plazo_dias, orden) values
  ('prospecto',  'Prospecto',  'Primer contacto (llamado o WhatsApp)',                     7,   1),
  ('contactado', 'Contactado', 'Mandar lista de precios y catálogo',                       3,   2),
  ('negociando', 'Negociando', 'Hacer seguimiento de la propuesta',                        5,   3),
  ('activo',     'Activo',     'Contacto para reposición o novedades',                     30,  4),
  ('en_riesgo',  'En riesgo',  'Llamar para saber por qué no repuso y ofrecer una promo',  3,   5),
  ('inactivo',   'Inactivo',   'Campaña de reactivación o visita',                         7,   6),
  ('perdido',    'Perdido',    'Revisar de nuevo',                                         180, 7)
on conflict (estado) do nothing;


-- ---------------------------------------------------------------------
-- 3. Clientes y contactos
-- ---------------------------------------------------------------------
create table if not exists public.clientes (
  id                 bigint generated always as identity primary key,
  id_contabilium     bigint unique,          -- IdCliente en Contabilium: el puente con las ventas
  razon_social       text not null,
  cuit               text,
  zona               text,
  rubro              text,
  vendedor           text,
  estado_manual      text check (estado_manual in ('prospecto', 'contactado', 'negociando', 'perdido')),
  perdido_el         date,                   -- se completa al marcarlo como perdido
  motivo_perdido     text,
  descuento_especial int  not null default 0 check (descuento_especial in (0, 5, 10, 15)),
  notas              text not null default '',
  creado             timestamptz not null default now()
);

create table if not exists public.contactos (
  id         bigint generated always as identity primary key,
  cliente_id bigint not null references public.clientes (id) on delete cascade,
  nombre     text not null,
  rol        text,
  telefono   text,
  email      text
);
create index if not exists contactos_cliente_idx on public.contactos (cliente_id);


-- ---------------------------------------------------------------------
-- 4. Ventas traídas de Contabilium
-- ---------------------------------------------------------------------
create table if not exists public.pedidos (
  id                         bigint generated always as identity primary key,
  cliente_id                 bigint not null references public.clientes (id) on delete cascade,
  id_comprobante_contabilium bigint not null unique,   -- evita cargar dos veces el mismo comprobante
  numero                     text,
  tipo_fc                    text not null,            -- FCA, FCB, NCA, NCB...
  es_nota_credito            boolean not null default false,
  fecha                      date not null,
  total_con_iva              numeric(16, 2) not null,  -- negativo en notas de crédito
  total_sin_iva              numeric(16, 2) not null,
  unidades                   numeric(14, 2) not null default 0,
  creado                     timestamptz not null default now()
);
create index if not exists pedidos_cliente_fecha_idx on public.pedidos (cliente_id, fecha);

create table if not exists public.pedido_items (
  id              bigint generated always as identity primary key,
  pedido_id       bigint not null references public.pedidos (id) on delete cascade,
  codigo          text,
  concepto        text,
  cantidad        numeric(14, 2) not null default 0,
  precio_unitario numeric(16, 2),
  subtotal        numeric(16, 2)
);
create index if not exists pedido_items_pedido_idx on public.pedido_items (pedido_id);

create table if not exists public.sincronizaciones (
  id                  bigint generated always as identity primary key,
  desde               date not null,
  hasta               date not null,
  inicio              timestamptz not null default now(),
  fin                 timestamptz,
  comprobantes_leidos int not null default 0,
  pedidos_nuevos      int not null default 0,
  error               text
);


-- ---------------------------------------------------------------------
-- 5. Seguimiento: interacciones y tareas
-- ---------------------------------------------------------------------
create table if not exists public.interacciones (
  id         bigint generated always as identity primary key,
  cliente_id bigint not null references public.clientes (id) on delete cascade,
  fecha      date not null default current_date,
  canal      text not null check (canal in ('llamado', 'whatsapp', 'visita', 'mail', 'otro')),
  resultado  text not null default '',
  notas      text not null default '',
  usuario    text not null default coalesce(auth.jwt() ->> 'email', '')
);
create index if not exists interacciones_cliente_idx on public.interacciones (cliente_id, fecha);

create table if not exists public.tareas (
  id            bigint generated always as identity primary key,
  cliente_id    bigint not null references public.clientes (id) on delete cascade,
  accion        text not null,
  vence         date not null,
  origen        text not null check (origen in ('estado', 'ventana', 'manual')),
  estado_origen text,                      -- en tareas de origen 'estado': para qué estado se creó
  hecha         boolean not null default false,
  hecha_el      timestamptz,
  usuario       text,                      -- quién la cerró ('sistema' si se cerró sola)
  creado        timestamptz not null default now()
);
create index if not exists tareas_pendientes_idx on public.tareas (vence) where not hecha;
-- Una sola tarea automática pendiente por cliente y por origen
create unique index if not exists tareas_una_auto_pendiente
  on public.tareas (cliente_id, origen) where not hecha and origen <> 'manual';


-- ---------------------------------------------------------------------
-- 6. Cuenta corriente (se mantiene de la v1)
-- ---------------------------------------------------------------------
create table if not exists public.movimientos (
  id          bigint generated always as identity primary key,
  cliente_id  bigint not null references public.clientes (id) on delete cascade,
  fecha       date not null,
  tipo        text not null check (tipo in ('Deuda', 'Entrega', 'Ajuste')),  -- Deuda suma, Entrega resta, Ajuste va con su signo
  monto       numeric(16, 2) not null default 0,
  comprobante text not null default '',
  medio       text not null default '',
  obs         text not null default '',
  creado_por  text not null default coalesce(auth.jwt() ->> 'email', ''),
  creado      timestamptz not null default now()
);
create index if not exists movimientos_cliente_idx on public.movimientos (cliente_id, fecha);


-- ---------------------------------------------------------------------
-- 7. Vistas calculadas (nada de esto se carga a mano)
-- ---------------------------------------------------------------------

-- Ventanas del mínimo: cada factura fuera de una ventana abre una nueva de `dias_ventana` días
create or replace view public.v_ventanas with (security_invoker = true) as
with recursive facturas as (
  select cliente_id, fecha,
         row_number() over (partition by cliente_id order by fecha, id) as n
  from public.pedidos
  where not es_nota_credito
),
cadena as (
  select cliente_id, n, fecha as inicio
  from facturas where n = 1
  union all
  select f.cliente_id, f.n,
         case when f.fecha > c.inicio + public.param('dias_ventana')::int then f.fecha else c.inicio end
  from cadena c
  join facturas f on f.cliente_id = c.cliente_id and f.n = c.n + 1
),
ventanas as (
  select distinct cliente_id, inicio,
         inicio + public.param('dias_ventana')::int as cierre
  from cadena
),
sumas as (
  select v.cliente_id, v.inicio, v.cierre,
         coalesce(sum(p.total_con_iva), 0) as acumulado,
         count(p.id) filter (where not p.es_nota_credito) as pedidos
  from ventanas v
  left join public.pedidos p
    on p.cliente_id = v.cliente_id and p.fecha between v.inicio and v.cierre
  group by v.cliente_id, v.inicio, v.cierre
)
select cliente_id,
       row_number() over (partition by cliente_id order by inicio) as numero,
       inicio, cierre, acumulado, pedidos,
       greatest(public.param('monto_minimo') - acumulado, 0) as falta,
       case when acumulado >= public.param('monto_minimo') then 'cumplida'
            when current_date <= cierre then 'abierta'
            else 'no_cumplida' end as estado,
       case when current_date <= cierre then cierre - current_date end as dias_restantes
from sumas;

-- Estado de cada cliente, calculado con la fecha de la última compra
create or replace view public.v_estado_cliente with (security_invoker = true) as
with ultima as (
  select cliente_id, max(fecha) as ultima_compra, min(fecha) as primera_compra
  from public.pedidos where not es_nota_credito
  group by cliente_id
),
primera as (
  select distinct on (cliente_id) cliente_id, total_con_iva as monto_primera_compra
  from public.pedidos where not es_nota_credito
  order by cliente_id, fecha, id
)
select c.id as cliente_id,
       u.ultima_compra,
       current_date - u.ultima_compra as dias_sin_compra,
       case
         when c.estado_manual = 'perdido' and (u.ultima_compra is null or u.ultima_compra <= c.perdido_el) then 'perdido'
         when u.ultima_compra is null then coalesce(nullif(c.estado_manual, 'perdido'), 'prospecto')
         when current_date - u.ultima_compra <= public.param('dias_riesgo')   then 'activo'
         when current_date - u.ultima_compra <= public.param('dias_inactivo') then 'en_riesgo'
         else 'inactivo'
       end as estado,
       -- Regla de alta: la primera compra tiene que superar el mínimo por sí sola
       pr.monto_primera_compra >= public.param('monto_minimo') as alta_cumple_minimo
from public.clientes c
left join ultima u  on u.cliente_id = c.id
left join primera pr on pr.cliente_id = c.id;

-- Categoría A/B/C por lo comprado en los últimos 12 meses (con IVA)
create or replace view public.v_categoria_abc with (security_invoker = true) as
with total12 as (
  select cliente_id, sum(total_con_iva) as total_12m
  from public.pedidos
  where fecha > current_date - interval '12 months'
  group by cliente_id
  having sum(total_con_iva) > 0
),
ranking as (
  select cliente_id, total_12m,
         row_number() over (order by total_12m desc) as puesto,
         count(*) over () as cantidad
  from total12
)
select cliente_id, total_12m, puesto,
       case when puesto * 100.0 / cantidad <= public.param('corte_a') then 'A'
            when puesto * 100.0 / cantidad <= public.param('corte_b') then 'B'
            else 'C' end as categoria
from ranking;

-- Indicadores por cliente (solo consulta)
create or replace view public.v_indicadores_cliente with (security_invoker = true) as
with anio as (
  select cliente_id,
         sum(total_con_iva) as total_anio,
         count(*) filter (where not es_nota_credito) as pedidos_anio,
         sum(unidades) as unidades_anio
  from public.pedidos
  where fecha >= date_trunc('year', current_date)
  group by cliente_id
),
frecuencia as (
  select cliente_id,
         case when count(*) > 1 then round((max(fecha) - min(fecha))::numeric / (count(*) - 1)) end as dias_entre_compras
  from public.pedidos
  where not es_nota_credito and fecha > current_date - interval '12 months'
  group by cliente_id
)
select c.id as cliente_id,
       coalesce(a.total_anio, 0)    as total_anio,
       coalesce(a.pedidos_anio, 0)  as pedidos_anio,
       coalesce(a.unidades_anio, 0) as unidades_anio,
       case when a.pedidos_anio > 0 then round(a.total_anio / a.pedidos_anio, 2) end as ticket_promedio,
       f.dias_entre_compras
from public.clientes c
left join anio a       on a.cliente_id = c.id
left join frecuencia f on f.cliente_id = c.id;

-- Año actual hasta hoy vs. el mismo período del año anterior
create or replace view public.v_comparacion_anual with (security_invoker = true) as
with periodos as (
  select date_trunc('year', current_date)::date                       as ini_actual,
         current_date                                                 as fin_actual,
         (date_trunc('year', current_date) - interval '1 year')::date as ini_anterior,
         (current_date - interval '1 year')::date                     as fin_anterior
)
select p.cliente_id,
       sum(p.total_con_iva) filter (where p.fecha between pe.ini_actual and pe.fin_actual)                              as monto_actual,
       sum(p.total_con_iva) filter (where p.fecha between pe.ini_anterior and pe.fin_anterior)                          as monto_anterior,
       count(*) filter (where not p.es_nota_credito and p.fecha between pe.ini_actual and pe.fin_actual)               as pedidos_actual,
       count(*) filter (where not p.es_nota_credito and p.fecha between pe.ini_anterior and pe.fin_anterior)           as pedidos_anterior,
       sum(p.unidades) filter (where p.fecha between pe.ini_actual and pe.fin_actual)                                   as unidades_actual,
       sum(p.unidades) filter (where p.fecha between pe.ini_anterior and pe.fin_anterior)                               as unidades_anterior
from public.pedidos p
cross join periodos pe
where p.fecha between pe.ini_anterior and pe.fin_actual
group by p.cliente_id;

-- Saldo de cuenta corriente de cada cliente
create or replace view public.v_saldos with (security_invoker = true) as
select cliente_id,
       sum(monto) as saldo,
       max(fecha) filter (where tipo = 'Entrega') as ultimo_pago,
       count(*) as movimientos
from public.movimientos
group by cliente_id;

-- Todo junto: lo que muestra la lista de clientes
create or replace view public.v_clientes with (security_invoker = true) as
select c.*,
       e.estado, e.ultima_compra, e.dias_sin_compra, e.alta_cumple_minimo,
       abc.categoria, abc.total_12m,
       i.total_anio, i.pedidos_anio, i.unidades_anio, i.ticket_promedio, i.dias_entre_compras,
       va.estado as ventana_estado, va.falta as ventana_falta, va.dias_restantes as ventana_dias_restantes,
       s.saldo
from public.clientes c
join public.v_estado_cliente e           on e.cliente_id = c.id
left join public.v_categoria_abc abc     on abc.cliente_id = c.id
left join public.v_indicadores_cliente i on i.cliente_id = c.id
left join lateral (
  select * from public.v_ventanas v where v.cliente_id = c.id order by v.inicio desc limit 1
) va on true
left join public.v_saldos s on s.cliente_id = c.id;


-- ---------------------------------------------------------------------
-- 8. Tareas automáticas
--    select public.generar_tareas();  → se va a programar para que corra todos los días
-- ---------------------------------------------------------------------
create or replace function public.generar_tareas() returns void
  language plpgsql set search_path = public as $$
begin
  -- a) Cerrar tareas de estado que ya no corresponden (el cliente cambió de estado)
  update tareas t
     set hecha = true, hecha_el = now(), usuario = 'sistema'
    from v_estado_cliente e
   where t.cliente_id = e.cliente_id
     and t.origen = 'estado' and not t.hecha
     and t.estado_origen is distinct from e.estado;

  -- b) Crear la tarea del estado actual a quien no tenga una pendiente
  insert into tareas (cliente_id, accion, vence, origen, estado_origen)
  select e.cliente_id, es.accion_sugerida, current_date + es.plazo_dias, 'estado', e.estado
    from v_estado_cliente e
    join estados es on es.estado = e.estado
   where not exists (select 1 from tareas t
                      where t.cliente_id = e.cliente_id and t.origen = 'estado' and not t.hecha);

  -- c) Cerrar avisos de mínimo cuando la ventana ya se cumplió o venció
  update tareas t
     set hecha = true, hecha_el = now(), usuario = 'sistema'
   where t.origen = 'ventana' and not t.hecha
     and not exists (select 1 from v_ventanas v
                      where v.cliente_id = t.cliente_id and v.estado = 'abierta');

  -- d) Avisar cuando a una ventana abierta le quedan pocos días y falta plata
  insert into tareas (cliente_id, accion, vence, origen)
  select v.cliente_id,
         'Completar el mínimo: faltan $' || replace(to_char(v.falta, 'FM999,999,999'), ',', '.'),
         v.cierre, 'ventana'
    from v_ventanas v
   where v.estado = 'abierta'
     and v.dias_restantes <= param('dias_aviso_ventana')
     and not exists (select 1 from tareas t
                      where t.cliente_id = v.cliente_id and t.origen = 'ventana' and not t.hecha);
end;
$$;


-- ---------------------------------------------------------------------
-- 9. Seguridad: solo los emails de `permitidos` leen y escriben
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['permitidos', 'parametros', 'estados', 'clientes', 'contactos', 'pedidos',
                           'pedido_items', 'sincronizaciones', 'interacciones', 'tareas', 'movimientos'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;

  -- `permitidos` no tiene políticas: solo se edita desde el panel de Supabase
  foreach t in array array['parametros', 'estados', 'clientes', 'contactos', 'pedidos',
                           'pedido_items', 'sincronizaciones', 'interacciones', 'tareas'] loop
    execute format('drop policy if exists equipo on public.%I', t);
    execute format('create policy equipo on public.%I for all to authenticated
                    using (public.es_permitido()) with check (public.es_permitido())', t);
  end loop;
end $$;

-- Movimientos: todos los permitidos los ven; solo quien tenga movimientos = true los carga o cambia
drop policy if exists leer on public.movimientos;
drop policy if exists cargar on public.movimientos;
drop policy if exists modificar on public.movimientos;
drop policy if exists borrar on public.movimientos;
create policy leer      on public.movimientos for select to authenticated using (public.es_permitido());
create policy cargar    on public.movimientos for insert to authenticated with check (public.puede_movimientos());
create policy modificar on public.movimientos for update to authenticated using (public.puede_movimientos()) with check (public.puede_movimientos());
create policy borrar    on public.movimientos for delete to authenticated using (public.puede_movimientos());

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
grant execute on function public.es_permitido(), public.puede_movimientos(), public.param(text), public.generar_tareas() to authenticated;
revoke all on all tables in schema public from anon;
revoke execute on function public.generar_tareas() from anon, public;


-- ---------------------------------------------------------------------
-- 10. Tiempo real: lo que carga una persona lo ve la otra al instante
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['clientes', 'contactos', 'pedidos', 'interacciones', 'tareas', 'movimientos', 'parametros'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
