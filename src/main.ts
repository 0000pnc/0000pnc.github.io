import './style.css';
import { startApp } from './ui/app';

const mount = document.querySelector<HTMLElement>('#app');
if (!mount) {
  throw new Error('找不到应用挂载节点 #app');
}

startApp(mount);
