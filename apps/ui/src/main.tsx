// Entry point: fonts, styles, query client, the event socket, the router.
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/layout.css';
import './styles/views.css';
import './styles/responsive.css';
import './styles/checks.css';
import './styles/tester.css';
import './styles/a11y.css';
import './styles/android.css';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { EventsProvider } from './lib/events.tsx';
import { ToastProvider } from './lib/toast.tsx';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <EventsProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </EventsProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
