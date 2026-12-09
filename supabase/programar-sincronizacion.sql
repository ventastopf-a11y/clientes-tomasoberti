-- Carga diaria de facturas de Contabilium: todos los días a las 6:17 (hora de Argentina) llama a la función del servidor.
-- Se corre UNA vez en el SQL Editor (del proyecto de Supabase de la app), después de desplegar la función sincronizar-contabilium.
--
-- Antes de correrlo, reemplazá los dos valores marcados con <…>:
--   <URL del proyecto>       → Project Settings → API → Project URL (ej.: https://abcdxyz.supabase.co)
--   <CLAVE_SINCRONIZACION>   → la misma clave que cargaste como secreto de la función
-- Quedan guardados en el Vault de Supabase (cifrados), no en este archivo.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('<URL del proyecto>', 'url_proyecto')
where not exists (select 1 from vault.secrets where name = 'url_proyecto');
select vault.create_secret('<CLAVE_SINCRONIZACION>', 'clave_sincronizacion')
where not exists (select 1 from vault.secrets where name = 'clave_sincronizacion');

-- 9:17 UTC = 6:17 en Argentina. Si ya existía, se reemplaza.
select cron.schedule('sincronizar-contabilium', '17 9 * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'url_proyecto') || '/functions/v1/sincronizar-contabilium',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-clave-sincronizacion', (select decrypted_secret from vault.decrypted_secrets where name = 'clave_sincronizacion')),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000)
$$);

-- Para revisar las últimas corridas: select * from public.contabilium_cargas order by inicio desc limit 10;
-- Para dejar de correrla:            select cron.unschedule('sincronizar-contabilium');
