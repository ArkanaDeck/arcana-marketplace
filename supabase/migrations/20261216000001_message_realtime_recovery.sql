set lock_timeout = '5s';

-- Thread queries use chat_id (or the legacy room_id); alert updates include read rows.
create index if not exists messages_chat_id_idx on public.messages (chat_id);
create index if not exists messages_room_id_idx on public.messages (room_id);
create index if not exists message_notifications_recipient_id_idx on public.message_notifications (recipient_id);
create index if not exists message_notifications_chat_id_idx on public.message_notifications (chat_id);

alter table public.messages enable row level security;

-- Some deployments still have both older permissive SELECT policies.
drop policy if exists "Dashboard users can view chat messages" on public.messages;
drop policy if exists "Participants can view messages" on public.messages;
create policy "Participants can view messages"
on public.messages for select to authenticated
using (
    exists (
        select 1 from public.chats c
        where c.id = messages.chat_id
          and (select auth.uid()) in (c.buyer_id, c.seller_id)
          and not private.users_have_blocked(c.buyer_id, c.seller_id)
    )
    or exists (
        select 1 from public.chat_rooms r
        where r.id = messages.room_id
          and (select auth.uid()) in (r.buyer_id, r.seller_id)
          and not private.users_have_blocked(r.buyer_id, r.seller_id)
    )
);

do $$
begin
    if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages'
    ) then
        alter publication supabase_realtime add table public.messages;
    end if;
    if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_notifications'
    ) then
        alter publication supabase_realtime add table public.message_notifications;
    end if;
end;
$$;

reset lock_timeout;
