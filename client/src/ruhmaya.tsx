import { createRoot } from 'react-dom/client';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/poppins/latin-200.css';
import '@fontsource/poppins/latin-300.css';
import '@fontsource/poppins/latin-300-italic.css';
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import './modules/ruhmaya/ruhmaya.css';
import { App } from './app/App.js';
import { SynapseTrail } from './modules/ruhmaya/SynapseTrail.js';

createRoot(document.getElementById('root')!).render(<>
  <App/>
  <SynapseTrail/>
</>);
