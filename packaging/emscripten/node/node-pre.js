// node-pre.js -- Emscripten --pre-js for the Self VM Node CLI (-sNODERAWFS)
//
// Works around Emscripten 6.0.10 NODERAWFS giving symlinked directories lstat
// mode instead of fstat mode (so opendir/readdir works on symlinked directories).

Module['preRun'] = [].concat(Module['preRun'] || [], () => {
  if (typeof FS !== 'object' || typeof FS.open !== 'function') return;
  const fs = require('fs');
  const open = FS.open;
  FS.open = (...args) => {
    const stream = open(...args);
    if (stream && stream.node && typeof stream.nfd === 'number' && FS.isLink(stream.node.mode)) {
      stream.node.mode = fs.fstatSync(stream.nfd).mode;
    }
    return stream;
  };
});
