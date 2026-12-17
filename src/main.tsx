import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// After an update is deployed, an open tab may ask for a page file that no longer exists.
window.addEventListener('vite:preloadError', () => window.location.reload());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
