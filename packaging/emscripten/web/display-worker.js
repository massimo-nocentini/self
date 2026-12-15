// display-worker.js - OffscreenCanvas rendering worker for Self Morphic (UI2).

import { WebDisplayRenderer } from './display-renderer.js?v=@BUILD@';

let renderer = null;

self.onmessage = (ev) => {
  const msg = ev.data || {};
  switch (msg.type) {
    case 'init':
      renderer = new WebDisplayRenderer(msg.canvas);
      renderer.resize(msg.width || 1280, msg.height || 800, msg.dpr || 1);
      self.postMessage({ type: 'ready' });
      break;

    case 'resize':
      if (renderer) renderer.resize(msg.width, msg.height, msg.dpr || 1);
      break;

    case 'commands':
      if (renderer && msg.buffer) {
        const stats = renderer.replay(msg.buffer);
        if (stats.sawFlush) {
          self.postMessage({ type: 'frame', framesRendered: stats.framesRendered });
        }
      }
      break;

    default:
      break;
  }
};
