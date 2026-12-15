#!/bin/sh
# Launch the Self VM WebAssembly build under Node.js.
d=$(dirname "$0")
exec "${NODE:-node}" ${NODE_OPTIONS_WASM} "$d/Self.js" "$@"
