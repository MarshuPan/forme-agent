import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './style.css';

const root = document.getElementById('root');
if (!root) throw new Error('forme UI preview root is missing.');
createRoot(root).render(<StrictMode><App /></StrictMode>);
