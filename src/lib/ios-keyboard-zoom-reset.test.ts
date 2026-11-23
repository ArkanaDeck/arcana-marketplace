import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installIosKeyboardZoomReset } from './ios-keyboard-zoom-reset';

const ORIGINAL = 'width=device-width, initial-scale=1.0, viewport-fit=cover';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

const createWindow = ({ userAgent = IPHONE_UA, scale = 1.6 } = {}) => {
    const meta = { content: ORIGINAL, dataset: {} as Record<string, string> };
    let focusOut: (() => void) | undefined;
    const doc = {
        activeElement: null as { matches: (selector: string) => boolean } | null,
        querySelector: () => meta,
        addEventListener: (_type: string, listener: () => void) => { focusOut = listener; },
        removeEventListener: vi.fn(),
    };
    const win = {
        navigator: { userAgent, platform: 'iPhone', maxTouchPoints: 5 },
        document: doc,
        visualViewport: { scale },
        setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
        clearTimeout: (id: number) => clearTimeout(id),
    } as unknown as Window;
    return { win, doc, meta, fireFocusOut: () => focusOut?.() };
};

describe('installIosKeyboardZoomReset', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('pins scale to 1 when the keyboard hides, then restores the viewport so pinch zoom still works', () => {
        const { win, meta, fireFocusOut } = createWindow();
        installIosKeyboardZoomReset(win);
        fireFocusOut();
        vi.advanceTimersByTime(0);
        expect(meta.content).toBe(`${ORIGINAL}, maximum-scale=1`);
        vi.advanceTimersByTime(300);
        expect(meta.content).toBe(ORIGINAL);
    });

    it('does not reset while focus moves to another field', () => {
        const { win, doc, meta, fireFocusOut } = createWindow();
        installIosKeyboardZoomReset(win);
        doc.activeElement = { matches: () => true };
        fireFocusOut();
        vi.advanceTimersByTime(0);
        expect(meta.content).toBe(ORIGINAL);
    });

    it('leaves non-zoomed pages and non-iOS browsers untouched', () => {
        const normal = createWindow({ scale: 1 });
        installIosKeyboardZoomReset(normal.win);
        normal.fireFocusOut();
        const desktop = createWindow({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)' });
        installIosKeyboardZoomReset(desktop.win);
        desktop.fireFocusOut();
        vi.advanceTimersByTime(0);
        expect(normal.meta.content).toBe(ORIGINAL);
        expect(desktop.meta.content).toBe(ORIGINAL);
    });
});
