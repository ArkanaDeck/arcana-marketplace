export const STANDARD_CONTENT_LINK_MESSAGE = 'Website URLs, social profile links, and email addresses cannot be added to standard listings or profiles. Please remove the link or email from your text box to continue.';

const CONTACT_LINK_MASK = '[Contact Link Hidden - Direct external routing is reserved for verified store accounts]';
const DOMAIN_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const EMAIL_LOCAL_PART = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const URL_TAIL = '[^\\s<>"\']*';
// Capture the leading boundary instead of using lookbehind, which is unsupported on iOS 15.
const LINK_PATTERN = new RegExp(
    `(^|[^a-z0-9_@-])(${EMAIL_LOCAL_PART}(?:\\.${EMAIL_LOCAL_PART})*@(?:${DOMAIN_LABEL}\\.)+[a-z]{2,63}\\b`
    + `|(?:https?:\\/\\/|www\\.)${URL_TAIL}`
    + `|(?:${DOMAIN_LABEL}\\.)+(?:co\\.uk|com|net|org|io|link|app|xyz)(?![a-z0-9-])(?:[/?#]${URL_TAIL})?)`,
    'gi',
);

function trimLinkPunctuation(value: string): string {
    let link = value.replace(/[.,!?;:]+$/, '');
    const brackets: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    while (brackets[link.slice(-1)]) {
        const closing = link.slice(-1);
        const opening = brackets[closing];
        if (link.split(closing).length <= link.split(opening).length) break;
        link = link.slice(0, -1).replace(/[.,!?;:]+$/, '');
    }
    return link;
}

// Only link/email shapes are matched; phone numbers, street addresses and postcodes are not candidates.
export function scanForWebLinksAndEmails(text: string): string[] {
    return Array.from(text.matchAll(LINK_PATTERN), (match) => trimLinkPunctuation(match[2]));
}

export function maskWebLinksAndEmails(text: string): string {
    return text.replace(LINK_PATTERN, (_match, prefix: string, link: string) => prefix + CONTACT_LINK_MASK + link.slice(trimLinkPunctuation(link).length));
}
