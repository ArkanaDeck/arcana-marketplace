-- Run against an isolated database, or the linked project with --remote --yes.
-- All fixtures, HTTP wake-ups, and changes are rolled back; no email is sent.
begin;
do $$
begin
    if (select count(*) from pg_publication_tables where pubname = 'supabase_realtime'
        and schemaname = 'public' and tablename in ('messages', 'message_notifications')) <> 2 then
        raise exception 'Messages and recipient notifications must both be published to Realtime';
    end if;
end;
$$;
insert into auth.users(id, email) values
('f0000000-0000-4000-8000-000000000001', 'notification-buyer@example.invalid'),
('f0000000-0000-4000-8000-000000000002', 'notification-seller@example.invalid'),
('f0000000-0000-4000-8000-000000000003', 'notification-stranger@example.invalid');
insert into public.listings(id, seller_id, name, listing_type, price, condition) values
('f0000000-0000-4000-8000-000000000010', 'f0000000-0000-4000-8000-000000000002', 'Notification regression fixture', 'free', 0, 'good');
insert into public.chats(id, listing_id, buyer_id, seller_id) values
('f0000000-0000-4000-8000-000000000020', 'f0000000-0000-4000-8000-000000000010', 'f0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002');
insert into public.chat_rooms(id, listing_id, buyer_id, seller_id) values
('f0000000-0000-4000-8000-000000000021', 'f0000000-0000-4000-8000-000000000010', 'f0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002');

do $$
begin
    begin
        update public.listings set listing_type = 'sale' where id = 'f0000000-0000-4000-8000-000000000010';
        raise exception 'Zero-price paid listing was accepted';
    exception when check_violation then null;
    end;
    update public.profiles set direct_payment_link = 'https://paypal.me/seller' where id = 'f0000000-0000-4000-8000-000000000002';
    begin
        update public.profiles set direct_payment_link = 'https://paypal.me.evil.example/pay' where id = 'f0000000-0000-4000-8000-000000000002';
        raise exception 'Spoofed payment domain was accepted';
    exception when raise_exception then
        if sqlerrm = 'Spoofed payment domain was accepted' then raise; end if;
    end;
    update public.profiles set website_url = 'https://verified.example/store', website_link_active = true,
        website_link_expires_at = now() + interval '1 day' where id = 'f0000000-0000-4000-8000-000000000002';
    update public.profiles set direct_payment_link = 'https://verified.example/checkout' where id = 'f0000000-0000-4000-8000-000000000002';
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'f0000000-0000-4000-8000-000000000001', true);
insert into public.messages(id, chat_id, sender_id, text, created_at) values
('f0000000-0000-4000-8000-000000000030', 'f0000000-0000-4000-8000-000000000020', 'f0000000-0000-4000-8000-000000000001', 'First fixture message', now()),
('f0000000-0000-4000-8000-000000000031', 'f0000000-0000-4000-8000-000000000020', 'f0000000-0000-4000-8000-000000000001', 'Second fixture message', now());
insert into public.messages(id, room_id, sender_id, text_content) values
('f0000000-0000-4000-8000-000000000032', 'f0000000-0000-4000-8000-000000000021', 'f0000000-0000-4000-8000-000000000001', 'Legacy fixture message');
select public.register_push_token(repeat('a', 64), 'sandbox');
do $$
begin
    if (select count(*) from public.message_notifications) <> 0 then raise exception 'Sender can see recipient notifications'; end if;
end;
$$;
reset role;

do $$
declare first_id uuid; second_id uuid;
begin
    select id into first_id from public.message_notifications where message_id = 'f0000000-0000-4000-8000-000000000030';
    select id into second_id from public.message_notifications where message_id = 'f0000000-0000-4000-8000-000000000031';
    if first_id is null or second_id is null then raise exception 'Message insert did not enqueue notifications'; end if;
    if not public.reserve_message_email(first_id) then raise exception 'First email was suppressed'; end if;
    if not public.reserve_message_email(first_id) then raise exception 'Retry lost its email reservation'; end if;
    if public.reserve_message_email(second_id) then raise exception 'Chat email cooldown did not suppress a duplicate'; end if;
    update private.message_email_cooldowns set reserved_at = now() - interval '11 minutes'
        where recipient_id = 'f0000000-0000-4000-8000-000000000002';
    if not public.reserve_message_email(second_id) then raise exception 'Email did not resume after cooldown'; end if;
    if public.message_badge_count('f0000000-0000-4000-8000-000000000002') <> 2 then raise exception 'Unread badge count is wrong'; end if;
    perform public.record_message_push(first_id, repeat('a',64));
    if not public.message_push_delivered(first_id, repeat('a',64)) then raise exception 'Successful push was not recorded'; end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'f0000000-0000-4000-8000-000000000003', true);
do $$
begin
    if exists (select 1 from public.messages where chat_id = 'f0000000-0000-4000-8000-000000000020'
        or room_id = 'f0000000-0000-4000-8000-000000000021') then raise exception 'Stranger can see conversation messages'; end if;
    if (select count(*) from public.message_notifications) <> 0 then raise exception 'Stranger can see notifications'; end if;
    begin
        perform public.mark_chat_read('f0000000-0000-4000-8000-000000000020', array['f0000000-0000-4000-8000-000000000030'::uuid]);
        raise exception 'Stranger can mark another conversation read';
    exception when raise_exception then
        if sqlerrm = 'Stranger can mark another conversation read' then raise; end if;
    end;
end;
$$;
select set_config('request.jwt.claim.sub', 'f0000000-0000-4000-8000-000000000002', true);
do $$
begin
    if (select count(*) from public.messages where chat_id = 'f0000000-0000-4000-8000-000000000020') <> 2
        or (select count(*) from public.messages where room_id = 'f0000000-0000-4000-8000-000000000021') <> 1
        then raise exception 'Seller cannot see chat or legacy room messages'; end if;
    if (select count(*) from public.message_notifications) <> 2 then raise exception 'Seller cannot see buyer notifications'; end if;
end;
$$;
select public.mark_chat_read('f0000000-0000-4000-8000-000000000020', array['f0000000-0000-4000-8000-000000000030'::uuid]);
select public.register_push_token(repeat('a', 64), 'production');
do $$
begin
    if (select count(*) from public.message_notifications where read_at is null) <> 1 then raise exception 'Read acknowledgement cleared an unseen message with the same timestamp'; end if;
    if not exists (select 1 from public.push_tokens where token = repeat('a',64) and user_id = auth.uid() and environment = 'production') then
        raise exception 'Device token was not transferred to the signed-in account';
    end if;
end;
$$;
insert into public.user_blocks(blocker_id, blocked_id) values ('f0000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001');
do $$
begin
    if exists (select 1 from public.messages where chat_id = 'f0000000-0000-4000-8000-000000000020'
        or room_id = 'f0000000-0000-4000-8000-000000000021') then raise exception 'Blocked conversation messages remain visible'; end if;
    if exists (select 1 from public.message_notifications) then raise exception 'Blocked chat remains visible in unread alerts'; end if;
end;
$$;
reset role;
do $$
begin
    if public.message_badge_count('f0000000-0000-4000-8000-000000000002') <> 0 then raise exception 'Native badge includes a blocked conversation'; end if;
end;
$$;
rollback;
select 'Message notification, RLS, cooldown, payment-link and giveaway checks passed (fixtures rolled back)' as result;
