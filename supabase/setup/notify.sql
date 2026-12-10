-- Supabase-only setup for reminders (run once; not part of the migrations because the
-- local test database has no pg_cron / pg_net / Vault).
--
-- 1. Put the secrets in Vault (values are not in this repo):
--      select vault.create_secret('<{"publicKey":{...},"privateKey":{...}} VAPID JWKs>', 'notify_vapid_keys');
--      select vault.create_secret('https://notes-app.example.workers.dev', 'notify_vapid_subject');
--      select vault.create_secret('<random string>', 'notify_cron_secret');
--      select vault.create_secret('https://<project>.supabase.co/functions/v1/notify', 'notify_url');
-- 2. Run the rest of this file.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- The notify function reads its settings from here (service role only).
create or replace function public.notify_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb)
  from vault.decrypted_secrets
  where name in ('notify_vapid_keys', 'notify_vapid_subject', 'notify_cron_secret');
$$;
revoke all on function public.notify_config() from public, anon, authenticated;
grant execute on function public.notify_config() to service_role;

-- Every minute: due reminders and pushes.
select cron.unschedule(jobid) from cron.job where jobname in ('notify-every-minute', 'notify-cleanup');
select cron.schedule('notify-every-minute', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'notify_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
$job$);
-- Keep the job history small; drop notifications older than 90 days.
select cron.schedule('notify-cleanup', '23 4 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '2 days';
  delete from public.notifications where created_at < now() - interval '90 days';
$job$);
