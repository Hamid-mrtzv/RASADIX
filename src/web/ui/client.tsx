import { MotionConfig } from 'motion/react';
import { hydrateRoot } from 'react-dom/client';
import { App, type AppProps } from './app.js';

const root = document.getElementById('root');
const data = document.getElementById('data')?.textContent;
if (root && data) {
  const props: AppProps = JSON.parse(data);
  hydrateRoot(
    root,
    <MotionConfig reducedMotion="user">
      <App {...props} />
    </MotionConfig>,
  );
}
