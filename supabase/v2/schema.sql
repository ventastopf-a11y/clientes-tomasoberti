-- Cartera Mayorista v2 · Tomás Oberti Supplies
-- Estructura de la base según el modelo lógico del 03/12/2026.
-- Se corre en el proyecto NUEVO de Supabase: SQL Editor → New query → pegar todo → Run.
-- Después se corre supabase/v2/calculos.sql (vistas y tareas automáticas).
-- Se puede volver a correr sin romper nada (todo es "if not exists" o reemplazable).
--
-- Qué se carga a mano: clientes, contactos, interacciones, tareas manuales, parámetros y movimientos.
-- Qué viene de Contabilium (2ª etapa): pedidos y sus ítems. Hasta entonces quedan los de la v1 (origen 'v1').
-- Los prospectos son clientes en captación (estado_manual = prospecto, contactado o negociando).
-- Qué se calcula y nunca se carga: estado, ventanas del mínimo, categoría A/B/C, indicadores y comparación entre años.

create extension if not exists pgcrypto;

-- ---------- acceso: quién puede entrar (además de tener usuario en Authentication) ----------
create table if not exists public.permitidos (
  email text primary key,
  movimientos boolean not null default false  -- true = puede cargar y modificar movimientos de cuenta corriente
);

-- ---------- parámetros del negocio (se cambian sin tocar el código) ----------
create table if not exists public.parametros (
  clave text primary key,
  valor numeric not null,
  descripcion text not null default ''
);
insert into public.parametros (clave, valor, descripcion) values
  ('monto_minimo', 1000000, 'Mínimo mayorista, con IVA'),
  ('dias_ventana', 30, 'Duración de cada ventana del mínimo'),
  ('dias_aviso_ventana', 7, 'Cuántos días antes del cierre se avisa si falta plata'),
  ('dias_riesgo', 60, 'Desde cuántos días sin compra pasa a En riesgo'),
  ('dias_inactivo', 90, 'Desde cuántos días sin compra pasa a Inactivo'),
  ('corte_a', 20, '% de clientes en categoría A'),
  ('corte_b', 50, '% acumulado hasta el final de la B (A + B)')
on conflict (clave) do nothing;

-- ---------- estados: acción sugerida y plazo de cada uno ----------
create table if not exists public.estados (
  estado text primary key,
  nombre text not null,
  accion_sugerida text not null,
  plazo_dias integer not null check (plazo_dias >= 0),
  orden integer not null
);
insert into public.estados (estado, nombre, accion_sugerida, plazo_dias, orden) values
  ('prospecto', 'Prospecto', 'Primer contacto (llamado o WhatsApp)', 7, 1),
  ('contactado', 'Contactado', 'Mandar lista de precios y catálogo', 3, 2),
  ('negociando', 'Negociando', 'Hacer seguimiento de la propuesta', 5, 3),
  ('activo', 'Activo', 'Contacto para reposición o novedades', 30, 4),
  ('en_riesgo', 'En riesgo', 'Llamar para saber por qué no repuso y ofrecer una promo', 3, 5),
  ('inactivo', 'Inactivo', 'Campaña de reactivación o visita', 7, 6),
  ('perdido', 'Perdido', 'Revisar de nuevo', 180, 7)
on conflict (estado) do nothing;

-- ---------- clientes ----------
create table if not exists public.clientes (
  id text primary key default ('c-' || replace(gen_random_uuid()::text, '-', '')),
  id_contabilium text unique,                 -- IdCliente en Contabilium: el puente con las ventas
  razon_social text not null,
  cuit text,
  zona text not null default '',
  rubro text not null default '',
  vendedor text not null default '',
  estado_manual text check (estado_manual in ('prospecto', 'contactado', 'negociando', 'perdido')),
  perdido_el date,                            -- cuándo se marcó perdido (si compra después, vuelve a la cartera)
  motivo_perdido text not null default '',
  descuento_especial smallint not null default 0 check (descuento_especial in (0, 5, 10, 15)),
  notas text not null default '',
  codigo integer unique,                      -- código de cuenta corriente (viene de la v1)
  creado timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- contactos: varias personas por cliente ----------
create table if not exists public.contactos (
  id uuid primary key default gen_random_uuid(),
  cliente_id text not null references public.clientes (id) on delete cascade,
  nombre text not null default '',
  rol text not null default '',
  telefono text not null default '',
  email text not null default '',
  creado timestamptz not null default now()
);
create index if not exists contactos_cliente_idx on public.contactos (cliente_id);

-- ---------- pedidos: un registro por comprobante (motor del CRM) ----------
create table if not exists public.pedidos (
  id text primary key default ('p-' || replace(gen_random_uuid()::text, '-', '')),
  cliente_id text not null references public.clientes (id) on delete cascade,
  id_comprobante_contabilium text unique,     -- evita duplicados en la carga automática
  numero text not null default '',
  tipo_fc text not null default 'Factura',    -- Factura o Nota de crédito
  fecha date not null,
  total_con_iva numeric(16, 2) not null,      -- se usa para el mínimo y la categoría (negativo en notas de crédito)
  total_sin_iva numeric(16, 2),
  unidades numeric(12, 2) not null default 0, -- negativo en notas de crédito
  origen text not null default 'manual' check (origen in ('contabilium', 'v1', 'manual')), -- 'v1': se reemplaza con la carga de Contabilium
  archivo text,                               -- PDF del comprobante en Storage (cargas a mano, hasta que funcione Contabilium)
  creado timestamptz not null default now()
);
create index if not exists pedidos_cliente_fecha_idx on public.pedidos (cliente_id, fecha);

create table if not exists public.pedido_items (
  id bigint generated always as identity primary key,
  pedido_id text not null references public.pedidos (id) on delete cascade,
  codigo text not null default '',
  concepto text not null default '',
  marca text not null default '',
  cantidad numeric(12, 2),
  precio_unitario numeric(16, 2),
  subtotal numeric(16, 2)
);
create index if not exists pedido_items_pedido_idx on public.pedido_items (pedido_id);

-- ---------- interacciones: historial de cada contacto ----------
create table if not exists public.interacciones (
  id uuid primary key default gen_random_uuid(),
  cliente_id text not null references public.clientes (id) on delete cascade,
  fecha date not null,
  canal text not null default 'WhatsApp' check (canal in ('Llamado', 'WhatsApp', 'Visita', 'Mail')),
  resultado text not null default '',
  notas text not null default '',
  usuario text not null default '',
  creado timestamptz not null default now()
);
create index if not exists interacciones_cliente_idx on public.interacciones (cliente_id, fecha);

-- ---------- tareas: lo que hay que hacer, con fecha ----------
create table if not exists public.tareas (
  id uuid primary key default gen_random_uuid(),
  cliente_id text not null references public.clientes (id) on delete cascade,
  accion text not null,
  vence date not null,
  origen text not null default 'manual' check (origen in ('estado', 'ventana', 'manual')),
  estado_ref text,                            -- para las de origen "estado": el estado que la generó (así se sabe si el cliente cambió)
  hecha boolean not null default false,
  hecha_el date,
  usuario text not null default '',
  creado timestamptz not null default now()
);
create index if not exists tareas_cliente_idx on public.tareas (cliente_id);
create index if not exists tareas_pendientes_idx on public.tareas (vence) where not hecha;
-- una sola tarea automática pendiente por cliente y por origen (las manuales pueden ser varias)
create unique index if not exists tareas_una_auto_pendiente on public.tareas (cliente_id, origen) where not hecha and origen <> 'manual';

-- ---------- movimientos de cuenta corriente (igual que en la v1) ----------
create table if not exists public.movimientos (
  id text primary key,
  f date not null,
  cid text not null,
  tipo text not null,
  monto numeric(16, 2) not null default 0,
  comp text not null default '',
  medio text not null default '',
  obs text not null default '',
  creado text not null default '',
  updated_at timestamptz not null default now()
);
create index if not exists movimientos_cid_idx on public.movimientos (cid);
create index if not exists movimientos_f_idx on public.movimientos (f);
create or replace view public.saldos with (security_invoker = true) as
  select cid, sum(monto) as saldo, max(f) filter (where tipo = 'Entrega') as ultimo_pago, count(*) as movimientos
  from public.movimientos group by cid;

-- ---------- sincronizaciones con Contabilium (control de la carga automática) ----------
create table if not exists public.sincronizaciones (
  id bigint generated always as identity primary key,
  inicio timestamptz not null default now(),
  fin timestamptz,
  desde date,
  hasta date,
  comprobantes_leidos integer not null default 0,
  pedidos_nuevos integer not null default 0,
  error text
);

-- ---------- updated_at al modificar un cliente ----------
create or replace function public.tocar_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists clientes_updated_at on public.clientes;
create trigger clientes_updated_at before update on public.clientes for each row execute function public.tocar_updated_at();

-- ---------- seguridad: solo los usuarios de `permitidos` leen y escriben ----------
create or replace function public.es_permitido() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.permitidos p where lower(p.email) = lower(auth.jwt() ->> 'email'));
$$;
create or replace function public.puede_movimientos() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.permitidos p where lower(p.email) = lower(auth.jwt() ->> 'email') and p.movimientos);
$$;

do $$
declare t text;
begin
  foreach t in array array['parametros', 'estados', 'clientes', 'contactos', 'pedidos', 'pedido_items', 'interacciones', 'tareas', 'sincronizaciones'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists equipo on public.%I', t);
    execute format('create policy equipo on public.%I for all to authenticated using (public.es_permitido()) with check (public.es_permitido())', t);
  end loop;
end $$;
alter table public.permitidos enable row level security;  -- sin políticas: solo se edita desde el panel de Supabase

-- movimientos: todos los leen, solo quien tenga permitidos.movimientos = true los carga o modifica
alter table public.movimientos enable row level security;
drop policy if exists leer on public.movimientos;
drop policy if exists cargar on public.movimientos;
drop policy if exists modificar on public.movimientos;
drop policy if exists borrar on public.movimientos;
create policy leer on public.movimientos for select to authenticated using (public.es_permitido());
create policy cargar on public.movimientos for insert to authenticated with check (public.puede_movimientos());
create policy modificar on public.movimientos for update to authenticated using (public.puede_movimientos()) with check (public.puede_movimientos());
create policy borrar on public.movimientos for delete to authenticated using (public.puede_movimientos());

-- ---------- permisos de la API: solo usuarios con sesión (y después filtra es_permitido) ----------
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.parametros, public.estados, public.clientes, public.contactos, public.pedidos,
  public.pedido_items, public.interacciones, public.tareas, public.movimientos, public.sincronizaciones to authenticated;
grant select on public.saldos to authenticated;
grant execute on function public.es_permitido(), public.puede_movimientos() to authenticated;
revoke all on public.permitidos, public.parametros, public.estados, public.clientes, public.contactos, public.pedidos, public.pedido_items,
  public.interacciones, public.tareas, public.movimientos, public.sincronizaciones, public.saldos from anon;

-- ---------- tiempo real: los cambios de uno se ven al instante en la otra pantalla ----------
do $$
declare t text;
begin
  foreach t in array array['parametros', 'estados', 'clientes', 'contactos', 'pedidos', 'pedido_items', 'interacciones', 'tareas', 'movimientos'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- comprobantes (PDF) en Storage, privados ----------
insert into storage.buckets (id, name, public) values ('comprobantes', 'comprobantes', false) on conflict (id) do nothing;
drop policy if exists "equipo lee comprobantes" on storage.objects;
create policy "equipo lee comprobantes" on storage.objects for select to authenticated using (bucket_id = 'comprobantes' and public.es_permitido());
drop policy if exists "equipo sube comprobantes" on storage.objects;
create policy "equipo sube comprobantes" on storage.objects for insert to authenticated with check (bucket_id = 'comprobantes' and public.es_permitido());
drop policy if exists "equipo borra comprobantes" on storage.objects;
create policy "equipo borra comprobantes" on storage.objects for delete to authenticated using (bucket_id = 'comprobantes' and public.es_permitido());
