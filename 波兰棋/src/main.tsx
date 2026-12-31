import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/base.css';
import './styles/countryball.css';
import './styles/home.css';
import './styles/game.css';
import './styles/board.css';
import './styles/panels.css';
import './styles/modal.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('未找到 #root 挂载点');
}

createRoot(container).render(<App />);
