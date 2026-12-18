import { createRoot } from 'react-dom/client';
import '@fontsource/dotgothic16/latin-400.css';
import '@fontsource/space-mono/latin-400.css';
import '@fontsource/space-mono/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './shared/styles/base.css';
import './shared/styles/components.css';
import { BrainerConsole } from './modules/brainer/index.js';

createRoot(document.getElementById('root')!).render(<BrainerConsole/>);
