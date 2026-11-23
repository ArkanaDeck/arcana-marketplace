const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

const isIosWebKit = (win: Window) => {
    const { userAgent, platform, maxTouchPoints } = win.navigator;
    return /iPad|iPhone|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
};

// Once no field has focus (keyboard hidden), snap any leftover WebKit zoom back to 1x.
// Briefly pinning maximum-scale forces the reset; restoring the original content keeps pinch zoom available.
export const installIosKeyboardZoomReset = (win: Window = window): (() => void) => {
    if (!isIosWebKit(win)) return () => undefined;
    const doc = win.document;
    let restoreTimer: number | undefined;

    const resetZoom = () => {
        if (doc.activeElement?.matches(EDITABLE_SELECTOR)) return;
        const viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
        const scale = win.visualViewport?.scale ?? 1;
        if (!viewport || scale <= 1.01) return;
        const original = viewport.dataset.originalContent ?? viewport.content;
        viewport.dataset.originalContent = original;
        viewport.content = `${original.replace(/,?\s*maximum-scale=[^,]*/i, '')}, maximum-scale=1`;
        win.clearTimeout(restoreTimer);
        restoreTimer = win.setTimeout(() => {
            viewport.content = original;
            delete viewport.dataset.originalContent;
        }, 300);
    };

    const onFocusOut = () => win.setTimeout(resetZoom, 0);
    doc.addEventListener('focusout', onFocusOut);
    return () => {
        doc.removeEventListener('focusout', onFocusOut);
        win.clearTimeout(restoreTimer);
    };
};
