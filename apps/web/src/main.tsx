import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { LegalPageView, legalPageFor } from './components/Legal';
import './styles.css';

const legalPage = legalPageFor(window.location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>{legalPage ? <LegalPageView page={legalPage} /> : <App />}</StrictMode>,
);
