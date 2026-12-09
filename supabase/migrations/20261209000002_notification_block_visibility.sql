-- Do not depend on older installations having block-aware chat SELECT policies.
alter policy "Recipients see their own message alerts" on public.message_notifications
using (
    recipient_id = auth.uid()
    and exists (
        select 1 from public.chats c where c.id = message_notifications.chat_id
        and not private.users_have_blocked(c.buyer_id, c.seller_id)
    )
);
