/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_regs_wasm.cpp.incl"

const char* RegisterNames[] = { "no_reg" };

extern "C" const char* locationName(Location) {
  return "wasm_loc";
}
