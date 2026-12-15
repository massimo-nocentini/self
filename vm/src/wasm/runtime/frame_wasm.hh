/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

// Included inside class frame.
 public:
  WasmFrame* as_wasm_frame() { return reinterpret_cast<WasmFrame*>(this); }
  const WasmFrame* as_wasm_frame() const { return reinterpret_cast<const WasmFrame*>(this); }
