import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './options.css';
import '../../theme';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
