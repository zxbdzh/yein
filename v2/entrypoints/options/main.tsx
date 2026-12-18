import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './options.css';

// 跟随系统配色；?theme=light|dark 只用于截图核对。
const forced = new URL(document.URL).searchParams.get('theme');
const media = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => {
  document.documentElement.dataset.theme =
    forced === 'light' || forced === 'dark' ? forced : media.matches ? 'dark' : 'light';
};
applyTheme();
media.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
