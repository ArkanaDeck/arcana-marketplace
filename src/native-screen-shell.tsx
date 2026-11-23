import React from 'react';
import { createPortal } from 'react-dom';

const NativeHeaderActions = React.createContext<HTMLElement | null>(null);

export const ScreenToolbar: React.FC<{ isNativeApp: boolean; actions: React.ReactNode; children: React.ReactNode; className?: string }> = ({ isNativeApp, actions, children, className = '' }) => {
    const nativeActions = React.useContext(NativeHeaderActions);
    if (isNativeApp) return nativeActions ? createPortal(actions, nativeActions) : null;
    return <div className={`screen-toolbar ${className}`}>{children}{actions}</div>;
};

type NativeScreenShellProps = {
    isNativeApp: boolean;
    title: string;
    onBack: () => void;
    children: React.ReactNode;
};

export const NativeScreenShell: React.FC<NativeScreenShellProps> = ({ isNativeApp, title, onBack, children }) => {
    const [actionsElement, setActionsElement] = React.useState<HTMLDivElement | null>(null);
    if (!isNativeApp) return <>{children}</>;

    return (
        <div className="container app-container native-route-container">
            <div className="frame">
                <header className="native-header">
                    <div className="native-header-bar">
                        <button type="button" className="header-back-button" onClick={onBack} aria-label="Back">
                            <span className="header-back-chevron" aria-hidden="true">‹</span>
                            <span className="header-back-label">Back</span>
                        </button>
                        <span className="native-header-screen-title">{title}</span>
                        <div className="native-header-actions" ref={setActionsElement} />
                    </div>
                </header>
                <main className="page-content main-viewport"><NativeHeaderActions.Provider value={actionsElement}>{children}</NativeHeaderActions.Provider></main>
            </div>
        </div>
    );
};