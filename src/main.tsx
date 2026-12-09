import './main-layout.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MainLayout } from './main-layout';
import { RealtimeErrorBoundary } from './realtime-error-boundary';
import { installNativeApiRouting } from './lib/native-api-routing';
import { installIosKeyboardZoomReset } from './lib/ios-keyboard-zoom-reset';
import { MessageNotifications } from './message-notifications';

installNativeApiRouting();
installIosKeyboardZoomReset();

const container = document.getElementById('app');

if (!container) {
    throw new Error("Failed to find the root element with id 'app'");
}

const root = createRoot(container);
root.render(
    <React.StrictMode>
        <HelmetProvider>
            <RealtimeErrorBoundary>
                <MessageNotifications><MainLayout /></MessageNotifications>
            </RealtimeErrorBoundary>
        </HelmetProvider>
    </React.StrictMode>
);
