-- Re-attach the sign-up rule after restoring app.sql (pg_dump of public/private does not carry triggers on auth.users).
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

