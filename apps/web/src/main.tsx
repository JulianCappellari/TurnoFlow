import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Portal } from './Portal.tsx';
import '@fontsource-variable/geist';
import './styles.css';

const Simulator = import.meta.env.DEV && location.pathname === '/simulador'
  ? lazy(() => import('./WhatsAppSandbox.tsx'))
  : null;

const isPortal = location.pathname === '/portal';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPortal ? <Portal /> : Simulator ? <Suspense fallback={<p role="status" className="pad">Cargando el simulador…</p>}><Simulator /></Suspense> : <App />}</StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(() => undefined); });
}
