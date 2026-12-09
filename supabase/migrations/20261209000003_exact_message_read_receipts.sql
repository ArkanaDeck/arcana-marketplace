-- A newest-message timestamp can accidentally acknowledge messages not yet rendered
-- when history fetches race with realtime, or multiple messages share a timestamp.
drop function public.mark_chat_read(uuid, uuid);
create function public.mark_chat_read(p_chat_id uuid, p_message_ids uuid[])
returns void language plpgsql security definer set search_path = pg_catalog, public
as $$
begin
    if not exists (select 1 from public.chats c where c.id = p_chat_id
        and auth.uid() in (c.buyer_id, c.seller_id)
        and not private.users_have_blocked(c.buyer_id, c.seller_id)) then
        raise exception 'Conversation unavailable.';
    end if;
    if p_message_ids is null or cardinality(p_message_ids) not between 1 and 500 then
        raise exception 'Provide between 1 and 500 displayed message IDs.';
    end if;
    update public.message_notifications set read_at = now()
    where chat_id = p_chat_id and recipient_id = auth.uid()
    and read_at is null and message_id = any(p_message_ids);
end;
$$;
revoke all on function public.mark_chat_read(uuid, uuid[]) from public, anon;
grant execute on function public.mark_chat_read(uuid, uuid[]) to authenticated;
notify pgrst, 'reload schema';
