/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_asmPrims_wasm.cpp.incl"

// Portable C++ implementations of the 11 integer primitives that native
// architectures provide in assembly (asmPrims_*.S).

static inline bool both_smi(oop a, oop b) {
  return (((uint32)a | (uint32)b) & Tag_Mask) == 0;
}

extern "C" {

oop smi_add_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  int32 res;
  if (__builtin_add_overflow((int32)rcvr, (int32)arg, &res))
    return ErrorCodes::vmString_prim_error(OVERFLOWERROR);
  return (oop)res;
}

oop smi_sub_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  int32 res;
  if (__builtin_sub_overflow((int32)rcvr, (int32)arg, &res))
    return ErrorCodes::vmString_prim_error(OVERFLOWERROR);
  return (oop)res;
}

oop smi_mul_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  int32 res;
  if (__builtin_mul_overflow((int32)rcvr, arg->value(), &res))
    return ErrorCodes::vmString_prim_error(OVERFLOWERROR);
  return (oop)res;
}

oop smi_and_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  return (oop)((uint32)rcvr & (uint32)arg);
}

oop smi_or_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  return (oop)((uint32)rcvr | (uint32)arg);
}

oop smi_xor_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  return (oop)((uint32)rcvr ^ (uint32)arg);
}

oop smi_complement_prim(smiOop rcvr) {
  if (!rcvr->is_smi())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  return (oop)((uint32)rcvr ^ ~(uint32)Tag_Mask);
}

oop smi_arithmetic_shift_left_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  int32 orig = (int32)rcvr;
  int32 s = arg->value();
  if (s < 0 || s >= 30) {
    if (orig == 0 && s >= 0) return smiOop_zero;
    return ErrorCodes::vmString_prim_error(OVERFLOWERROR);
  }
  uint32 res = (uint32)orig << (uint32)s;
  if (((int32)res >> s) != orig)
    return ErrorCodes::vmString_prim_error(OVERFLOWERROR);
  return (oop)res;
}

oop smi_logical_shift_left_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  uint32 shift = ((uint32)arg->value()) & 31u;
  return (oop)((uint32)rcvr << shift);
}

oop smi_arithmetic_shift_right_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  uint32 shift = ((uint32)arg->value()) & 31u;
  int32 res = ((int32)rcvr >> shift) & ~(int32)Tag_Mask;
  return (oop)res;
}

oop smi_logical_shift_right_prim(smiOop rcvr, smiOop arg) {
  if (!both_smi(rcvr, arg))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  uint32 shift = ((uint32)arg->value()) & 31u;
  uint32 res = ((uint32)rcvr >> shift) & ~(uint32)Tag_Mask;
  return (oop)res;
}

} // extern "C"
