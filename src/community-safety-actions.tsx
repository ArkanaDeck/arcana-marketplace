import React from 'react';
import { createPortal } from 'react-dom';
import { getUserBlockState, setUserBlocked, submitCommunityReport, type CommunityReportTargetType } from './community-safety';

type CommunitySafetyActionsProps = {
    targetType: CommunityReportTargetType;
    targetId: string;
    targetLabel: string;
    reportContext: string;
    blockedUserId?: string;
    onBlocked?: () => void;
    placement?: 'inline' | 'card';
};

export const CommunitySafetyActions: React.FC<CommunitySafetyActionsProps> = ({
    targetType,
    targetId,
    targetLabel,
    reportContext,
    blockedUserId,
    onBlocked,
    placement = 'inline',
}) => {
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [position, setPosition] = React.useState<React.CSSProperties>({ top: 0, right: 0, maxHeight: 0 });
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    const panelRef = React.useRef<HTMLDivElement>(null);
    const panelId = React.useId();
    const [reportOpen, setReportOpen] = React.useState(false);
    const [reason, setReason] = React.useState('');
    const [viewerId, setViewerId] = React.useState<string | null>(null);
    const [isBlocked, setIsBlocked] = React.useState(false);
    const [blockStateReady, setBlockStateReady] = React.useState(false);
    const [isSubmitting, setIsSubmitting] = React.useState(false);
    const [status, setStatus] = React.useState<string | null>(null);
    const reportLabel = `Report ${targetType === 'listing' ? 'listing' : targetType === 'seller' ? 'seller' : 'conversation'}`;

    const closeMenu = (restoreFocus = false) => {
        setMenuOpen(false);
        setReportOpen(false);
        if (restoreFocus) triggerRef.current?.focus();
    };

    const updatePosition = () => {
        const bounds = triggerRef.current?.getBoundingClientRect();
        if (!bounds) return;
        const below = window.innerHeight - bounds.bottom - 16;
        const above = bounds.top - 16;
        const openAbove = below < 300 && above > below;
        const panelWidth = Math.min(320, window.innerWidth - 16);
        setPosition({
            ...(openAbove ? { bottom: window.innerHeight - bounds.top + 8 } : { top: bounds.bottom + 8 }),
            right: Math.min(Math.max(8, window.innerWidth - bounds.right), window.innerWidth - panelWidth - 8),
            maxHeight: Math.max(0, openAbove ? above : below),
        });
    };

    const openMenu = () => {
        updatePosition();
        setBlockStateReady(false);
        setMenuOpen(true);
    };

    React.useEffect(() => {
        if (!menuOpen) return;
        panelRef.current?.querySelector<HTMLElement>(reportOpen ? 'textarea' : '[role="menuitem"]')?.focus();
        const dismissOutside = (event: PointerEvent) => {
            if (event.target instanceof Node && !panelRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) {
                closeMenu();
            }
        };
        const dismissOnEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
        };
        const dismissOnViewportChange = (event: Event) => {
            if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
            if (reportOpen && panelRef.current?.contains(document.activeElement)) {
                updatePosition();
                return;
            }
            closeMenu();
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('keydown', dismissOnEscape, true);
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', dismissOnViewportChange, true);
        return () => {
            document.removeEventListener('pointerdown', dismissOutside);
            document.removeEventListener('keydown', dismissOnEscape, true);
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', dismissOnViewportChange, true);
        };
    }, [menuOpen, reportOpen]);

    React.useEffect(() => {
        if (!blockedUserId || !menuOpen) return;
        let mounted = true;
        getUserBlockState(blockedUserId)
            .then(({ viewerId: currentViewerId, isBlocked: blocked }) => {
                if (!mounted) return;
                setViewerId(currentViewerId);
                setIsBlocked(blocked);
                setBlockStateReady(true);
            })
            .catch((error) => { if (mounted) setStatus(error instanceof Error ? error.message : 'Unable to check block status.'); });
        return () => { mounted = false; };
    }, [blockedUserId, menuOpen]);

    const submitReport = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isSubmitting || !reason.trim()) return;
        setIsSubmitting(true);
        setStatus(null);
        try {
            await submitCommunityReport(targetType, targetId, `${reportContext}\nReason: ${reason.trim()}`);
            setReason('');
            setReportOpen(false);
            setStatus('Thank you for reporting, our team will review this shortly');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to submit this report.');
        } finally {
            setIsSubmitting(false);
        }
    };

    const toggleBlock = async () => {
        if (!blockedUserId || isSubmitting) return;
        const nextBlocked = !isBlocked;
        if (nextBlocked && !window.confirm(`Block ${targetLabel}? They will no longer be able to contact you in Arkcards.`)) return;
        setIsSubmitting(true);
        setStatus(null);
        try {
            await setUserBlocked(blockedUserId, nextBlocked, { targetType, targetId });
            setIsBlocked(nextBlocked);
            setStatus(nextBlocked ? `${targetLabel} is blocked.` : `${targetLabel} is unblocked.`);
            if (nextBlocked) onBlocked?.();
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to update the block list.');
        } finally {
            setIsSubmitting(false);
        }
    };

    return <div className={`community-safety-actions community-safety-actions--${placement}`} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <button ref={triggerRef} type="button" className="community-safety-trigger"
            aria-label={`More options: ${reportLabel.toLowerCase()}${blockedUserId ? ' or block user' : ''}`}
            aria-haspopup={reportOpen ? 'dialog' : 'menu'} aria-expanded={menuOpen} aria-controls={menuOpen ? panelId : undefined}
            onClick={() => menuOpen ? closeMenu() : openMenu()}>
            <span aria-hidden="true">&bull;&bull;&bull;</span>
        </button>
        {menuOpen && createPortal(
            <div ref={panelRef} id={panelId} className="community-safety-panel" style={position}
                role={reportOpen ? 'dialog' : undefined} aria-label={reportOpen ? reportLabel : undefined}
                onClick={(event) => event.stopPropagation()}
                onBlur={(event) => {
                    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !triggerRef.current?.contains(event.relatedTarget)) closeMenu();
                }}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (reportOpen || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
                    const current = items.findIndex((item) => item === document.activeElement);
                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
                    items[next]?.focus();
                }}>
                {reportOpen ? (
                    <form onSubmit={submitReport}>
                        <h2>{reportLabel}</h2>
                        <label>Why are you reporting this {targetType}?
                            <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} minLength={5} required rows={3} />
                        </label>
                        <div className="community-safety-form-actions">
                            <button type="button" className="community-safety-cancel" disabled={isSubmitting} onClick={() => { setReportOpen(false); setStatus(null); }}>Cancel</button>
                            <button type="submit" className="community-safety-submit" disabled={isSubmitting || reason.trim().length < 5}>{isSubmitting ? 'Sending...' : 'Send report'}</button>
                        </div>
                    </form>
                ) : (
                    <div role="menu" aria-label="Safety options">
                        <button type="button" role="menuitem" className="community-safety-menu-item" onClick={() => { setReportOpen(true); setStatus(null); }}>{reportLabel}</button>
                        {blockedUserId && viewerId !== blockedUserId && <button type="button" role="menuitem" className="community-safety-menu-item community-safety-menu-item--danger" disabled={isSubmitting || !blockStateReady} onClick={() => void toggleBlock()}>{isBlocked ? 'Unblock user' : 'Block user'}</button>}
                    </div>
                )}
                {status && <p className="community-safety-status" role="status">{status}</p>}
            </div>, document.body,
        )}
    </div>;
};