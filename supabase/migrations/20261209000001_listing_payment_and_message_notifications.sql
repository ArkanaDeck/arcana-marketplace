-- Paid listings must be positive; giveaways and swaps always store zero.
alter table public.listings drop constraint if exists listings_price_check;
alter table public.listings drop constraint if exists listings_price_matches_type;
alter table public.listings add constraint listings_price_matches_type check (
    (listing_type = 'sale' and price > 0)
    or (listing_type in ('free', 'swap') and price = 0)
);

create or replace function public.guard_profile_payment_link()
returns trigger language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
    payment_host text;
begin
    if tg_op = 'UPDATE' and new.direct_payment_link is not distinct from old.direct_payment_link then
        return new;
    end if;
    new.direct_payment_link := nullif(trim(new.direct_payment_link), '');
    if new.direct_payment_link is null then return new; end if;
    payment_host := lower(substring(new.direct_payment_link from '^https://([A-Za-z0-9.-]+)(?:[/?#]|$)'));
    if payment_host is null or payment_host like '%.' or new.direct_payment_link ~ '[[:space:]\\]' then
        raise exception 'Enter a valid HTTPS payment link without credentials or a custom port.';
    end if;
    if payment_host = any(array[
        'buy.stripe.com', 'checkout.stripe.com', 'paypal.me', 'www.paypal.me',
        'paypal.com', 'www.paypal.com', 'wise.com', 'www.wise.com', 'wise.me',
        'revolut.me', 'www.revolut.me', 'revolut.com', 'www.revolut.com',
        'monzo.me', 'www.monzo.me', 'pay.monzo.com'
    ]) or exists (
        select 1 from public.profiles p where p.id = new.id
        and p.website_link_active and p.website_link_expires_at > now()
        and lower(substring(p.website_url from '^https://([A-Za-z0-9.-]+)(?:[/?#]|$)')) = payment_host
    ) or exists (
        select 1 from public.listings l where l.seller_id = new.id
        and l.review_status = 'approved' and l.external_link_active and l.external_link_expires_at > now()
        and lower(substring(l.external_store_url from '^https://([A-Za-z0-9.-]+)(?:[/?#]|$)')) = payment_host
    ) then return new;
    end if;
    raise exception 'Use a supported payment provider or your verified store checkout link.';
end;
$$;
drop trigger if exists profiles_guard_payment_link on public.profiles;
create trigger profiles_guard_payment_link before insert or update of direct_payment_link on public.profiles
for each row execute function public.guard_profile_payment_link();

create table public.push_tokens (
    token text primary key check (token ~ '^[A-Fa-f0-9]{64,200}$'),
    user_id uuid not null references auth.users(id) on delete cascade,
    environment text not null check (environment in ('sandbox', 'production')),
    updated_at timestamptz not null default now()
);
alter table public.push_tokens enable row level security;
revoke all on public.push_tokens from anon, authenticated;
grant select, delete on public.push_tokens to authenticated;
create policy "Users manage their own push tokens" on public.push_tokens
for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.register_push_token(p_token text, p_environment text)
returns void language plpgsql security definer set search_path = pg_catalog, public
as $$
begin
    if auth.uid() is null then raise exception 'Sign in to register push notifications.'; end if;
    insert into public.push_tokens(token, user_id, environment) values (p_token, auth.uid(), p_environment)
    on conflict (token) do update set user_id = excluded.user_id, environment = excluded.environment, updated_at = now();
end;
$$;
revoke all on function public.register_push_token(text, text) from public, anon;
grant execute on function public.register_push_token(text, text) to authenticated;

create table public.message_notifications (
    id uuid primary key default gen_random_uuid(),
    message_id uuid not null unique references public.messages(id) on delete cascade,
    chat_id uuid not null references public.chats(id) on delete cascade,
    recipient_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now(),
    read_at timestamptz,
    push_complete boolean not null default false,
    email_complete boolean not null default false,
    attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(),
    locked_until timestamptz,
    last_error text
);
create table private.message_push_deliveries (
    notification_id uuid not null references public.message_notifications(id) on delete cascade,
    token text not null,
    primary key (notification_id, token)
);

create or replace function public.record_message_push(p_notification_id uuid, p_token text)
returns void language sql security definer set search_path = pg_catalog, public
as $$
    insert into private.message_push_deliveries(notification_id, token) values (p_notification_id, p_token)
    on conflict do nothing;
$$;
create or replace function public.message_push_delivered(p_notification_id uuid, p_token text)
returns boolean language sql security definer set search_path = pg_catalog, public
as $$
    select exists (select 1 from private.message_push_deliveries where notification_id = p_notification_id and token = p_token);
$$;
revoke all on function public.record_message_push(uuid, text), public.message_push_delivered(uuid, text) from public, anon, authenticated;
grant execute on function public.record_message_push(uuid, text), public.message_push_delivered(uuid, text) to service_role;
create index message_notifications_unread_idx on public.message_notifications(recipient_id, chat_id) where read_at is null;
create index message_notifications_pending_idx on public.message_notifications(next_attempt_at) where not (push_complete and email_complete);
alter table public.message_notifications enable row level security;
revoke all on public.message_notifications from anon, authenticated;
grant select on public.message_notifications to authenticated;
grant all on public.message_notifications, public.push_tokens to service_role;
create policy "Recipients see their own message alerts" on public.message_notifications
for select to authenticated using (
    recipient_id = auth.uid() and exists (select 1 from public.chats c where c.id = chat_id)
);

create or replace function public.enqueue_message_notification()
returns trigger language plpgsql security definer set search_path = pg_catalog, public
as $$
begin
    if new.chat_id is not null then
        insert into public.message_notifications(message_id, chat_id, recipient_id)
        select new.id, c.id, case when new.sender_id = c.buyer_id then c.seller_id else c.buyer_id end
        from public.chats c where c.id = new.chat_id
        and new.sender_id in (c.buyer_id, c.seller_id)
        and not private.users_have_blocked(c.buyer_id, c.seller_id);
    end if;
    return new;
end;
$$;
create trigger messages_enqueue_notification after insert on public.messages
for each row execute function public.enqueue_message_notification();

create or replace function public.mark_chat_read(p_chat_id uuid, p_message_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public
as $$
declare boundary_time timestamptz;
begin
    if not exists (select 1 from public.chats c where c.id = p_chat_id
        and auth.uid() in (c.buyer_id, c.seller_id)
        and not private.users_have_blocked(c.buyer_id, c.seller_id)) then
        raise exception 'Conversation unavailable.';
    end if;
    select created_at into boundary_time from public.messages where id = p_message_id and chat_id = p_chat_id;
    if boundary_time is null then raise exception 'Message unavailable.'; end if;
    update public.message_notifications n set read_at = now()
    from public.messages m where n.message_id = m.id
    and n.chat_id = p_chat_id and n.recipient_id = auth.uid()
    and n.read_at is null and m.created_at <= boundary_time;
end;
$$;
revoke all on function public.mark_chat_read(uuid, uuid) from public, anon;
grant execute on function public.mark_chat_read(uuid, uuid) to authenticated;

create table private.message_email_cooldowns (
    recipient_id uuid not null references auth.users(id) on delete cascade,
    chat_id uuid not null references public.chats(id) on delete cascade,
    message_id uuid not null references public.messages(id) on delete cascade,
    reserved_at timestamptz not null default now(),
    primary key (recipient_id, chat_id)
);

create or replace function public.reserve_message_email(p_notification_id uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog, public
as $$
declare n public.message_notifications; reserved_message uuid;
begin
    select * into strict n from public.message_notifications where id = p_notification_id;
    insert into private.message_email_cooldowns(recipient_id, chat_id, message_id)
    values (n.recipient_id, n.chat_id, n.message_id)
    on conflict (recipient_id, chat_id) do update
    set message_id = excluded.message_id, reserved_at = now()
    where private.message_email_cooldowns.reserved_at <= now() - interval '10 minutes'
    returning message_id into reserved_message;
    if reserved_message is not null then return true; end if;
    return exists (select 1 from private.message_email_cooldowns c
        where c.recipient_id = n.recipient_id and c.chat_id = n.chat_id and c.message_id = n.message_id);
end;
$$;
revoke all on function public.reserve_message_email(uuid) from public, anon, authenticated;
grant execute on function public.reserve_message_email(uuid) to service_role;

create or replace function public.message_badge_count(p_recipient_id uuid)
returns bigint language sql stable security definer set search_path = pg_catalog, public
as $$
    select count(*) from public.message_notifications n
    join public.chats c on c.id = n.chat_id
    where n.recipient_id = p_recipient_id and n.read_at is null
    and not private.users_have_blocked(c.buyer_id, c.seller_id);
$$;
revoke all on function public.message_badge_count(uuid) from public, anon, authenticated;
grant execute on function public.message_badge_count(uuid) to service_role;

create or replace function public.claim_message_notifications()
returns setof public.message_notifications language sql security definer set search_path = pg_catalog, public
as $$
    update public.message_notifications set locked_until = now() + interval '5 minutes', attempts = attempts + 1
    where id in (
        select id from public.message_notifications
        where not (push_complete and email_complete)
        and next_attempt_at <= now() and (locked_until is null or locked_until < now())
        order by created_at limit 5 for update skip locked
    ) returning *;
$$;
revoke all on function public.claim_message_notifications() from public, anon, authenticated;
grant execute on function public.claim_message_notifications() to service_role;

do $$
begin
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
        alter publication supabase_realtime add table public.messages;
    end if;
    alter publication supabase_realtime add table public.message_notifications;
end;
$$;

-- Transactional outbox plus immediate wake-up and a one-minute retry sweep.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create or replace function private.dispatch_message_notifications()
returns void language plpgsql security definer set search_path = pg_catalog, public
as $$
declare endpoint text; webhook_secret text;
begin
    if not exists (select 1 from public.message_notifications where not (push_complete and email_complete)
        and next_attempt_at <= now() and (locked_until is null or locked_until < now())) then return; end if;
    select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'message_notification_url';
    select decrypted_secret into webhook_secret from vault.decrypted_secrets where name = 'message_notification_secret';
    if endpoint is null or webhook_secret is null then
        raise warning 'Message notifications pending: configure message_notification_url and message_notification_secret in Vault.';
        return;
    end if;
    perform net.http_post(url := endpoint, headers := jsonb_build_object(
        'Content-Type', 'application/json', 'x-notification-secret', webhook_secret
    ), body := '{}'::jsonb, timeout_milliseconds := 5000);
exception when others then
    -- A provider/network outage must never roll back a buyer's saved message.
    raise warning 'Message notification dispatch failed: %', sqlerrm;
end;
$$;
revoke all on function private.dispatch_message_notifications() from public, anon, authenticated;

create or replace function private.wake_message_notifications()
returns trigger language plpgsql security definer set search_path = pg_catalog, public
as $$
begin
    perform private.dispatch_message_notifications();
    return null;
end;
$$;
create trigger message_notifications_wake after insert on public.message_notifications
for each statement execute function private.wake_message_notifications();
select cron.schedule('notify-new-message-retry', '* * * * *', 'select private.dispatch_message_notifications()');
notify pgrst, 'reload schema';
