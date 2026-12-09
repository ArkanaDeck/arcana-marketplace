export type MessageDetails = {
    senderName: string;
    listingTitle: string;
    preview: string;
    chatId: string;
};

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]!);
}

export function buildMessageEmail(details: MessageDetails) {
    const replyUrl = `https://arkcards.com/messages?chatId=${encodeURIComponent(details.chatId)}`;
    return {
        subject: `${details.senderName} sent you a message on ArkCards`,
        text: `${details.senderName} messaged you about ${details.listingTitle}:\n\n${details.preview}\n\nReply: ${replyUrl}`,
        html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;color:#114e60"><h1>New message on ArkCards</h1><p><strong>${escapeHtml(details.senderName)}</strong> messaged you about <strong>${escapeHtml(details.listingTitle)}</strong>.</p><blockquote style="padding:16px;background:#f1f5f9;white-space:pre-wrap">${escapeHtml(details.preview)}</blockquote><p><a href="${replyUrl}" style="display:inline-block;padding:12px 20px;background:#114e60;color:white;border-radius:8px">Reply to message</a></p><p>Sign in to your ArkCards account to reply. For your safety, keep conversations in the app.</p></div>`,
    };
}

export async function sendMessageEmailViaGateway(serviceRoleKey: string, notificationId: string, details: MessageDetails, request = fetch): Promise<void> {
    const response = await request('https://arkcards.com/api/community?action=new-message-email', {
        method: 'POST',
        headers: { Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notificationId, content: buildMessageEmail(details) }),
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Message email gateway failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
}

function base64Url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createApnsJwt(teamId: string, keyId: string, privateKey: string): Promise<string> {
    const pem = privateKey.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
    const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
        { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const encode = (value: object) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
    const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(Date.now() / 1000) })}`;
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
    return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

export async function sendApplePush(options: {
    token: string;
    jwt: string;
    topic: string;
    sandbox: boolean;
    badge: number;
    messageId: string;
    details: MessageDetails;
}, request = fetch): Promise<'sent' | 'invalid-token'> {
    const response = await request(`https://api.${options.sandbox ? 'sandbox.' : ''}push.apple.com/3/device/${options.token}`, {
        method: 'POST',
        headers: {
            authorization: `bearer ${options.jwt}`, 'apns-topic': options.topic,
            'apns-push-type': 'alert', 'apns-priority': '10',
            'apns-id': options.messageId, 'apns-collapse-id': options.details.chatId,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            aps: { alert: { title: options.details.senderName, body: `${options.details.listingTitle}: ${options.details.preview}` }, sound: 'default', badge: options.badge },
            chatId: options.details.chatId,
        }),
        signal: AbortSignal.timeout(10000),
    });
    if (response.ok) return 'sent';
    const body = await response.text();
    if (response.status === 410 || (response.status === 400 && body.includes('"BadDeviceToken"'))) return 'invalid-token';
    throw new Error(`APNs message failed (${response.status}): ${body.slice(0, 300)}`);
}
