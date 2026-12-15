/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# ifndef PRIM_TRAMPOLINE_WASM_HH
# define PRIM_TRAMPOLINE_WASM_HH

# include <type_traits>
# include <utility>
# include <cstdint>

// Uniform WebAssembly primitive trampoline deduction.
//
// Every PrimDesc::_fn on WASM_ARCH has the single exact Wasm signature:
//   oop (*)(oop rcvr, oop* args, int32 nargs)   [Wasm: (i32, i32, i32) -> i32]
//
// This eliminates indirect call type mismatches for:
//   - 0-arg C_func_0 / C_get_var glue functions (which take 0 C parameters),
//   - primitives with up to 21 arguments (e.g., call_and_convert10_glue),
//   - void-returning internal helpers,
//   - typed oop subclass parameters (smiOop, stringOop, objVectorOop, etc.).

namespace wasm_prim_detail {

template<typename T>
inline T from_oop(oop x) {
  static_assert(std::is_pointer_v<T>, "Self primitive argument must be an oop/pointer type");
  return reinterpret_cast<T>(x);
}

template<typename R>
inline oop to_oop(R r) {
  static_assert(std::is_pointer_v<R>, "Self primitive return type must be an oop/pointer type");
  return reinterpret_cast<oop>(r);
}

template<auto Fn, typename F = decltype(Fn)>
struct Invoker;

// NULL / nullptr / 0 entries in PrimDesc tables
template<auto Fn>
struct Invoker<Fn, std::nullptr_t> {
  static constexpr fntype trampoline() { return nullptr; }
};

template<auto Fn>
struct Invoker<Fn, int> {
  static_assert(Fn == 0, "Only NULL/0 integer allowed as null fntype");
  static constexpr fntype trampoline() { return nullptr; }
};

template<auto Fn>
struct Invoker<Fn, long> {
  static_assert(Fn == 0, "Only NULL/0L integer allowed as null fntype");
  static constexpr fntype trampoline() { return nullptr; }
};

// 0-argument primitive: ignores rcvr (handles C_func_0 and C_get_var!)
template<auto Fn, typename R>
struct Invoker<Fn, R (*)()> {
  static oop call(oop, oop*, int32) {
    if constexpr (std::is_void_v<R>) {
      Fn();
      return smiOop_zero;
    } else {
      return to_oop(Fn());
    }
  }
  static constexpr fntype trampoline() { return &call; }
};

// 1-argument primitive: passes rcvr
template<auto Fn, typename R, typename A0>
struct Invoker<Fn, R (*)(A0)> {
  static oop call(oop rcvr, oop*, int32) {
    if constexpr (std::is_void_v<R>) {
      Fn(from_oop<A0>(rcvr));
      return smiOop_zero;
    } else {
      return to_oop(Fn(from_oop<A0>(rcvr)));
    }
  }
  static constexpr fntype trampoline() { return &call; }
};

// N-argument primitive (N >= 2): passes rcvr + args[0..N-2]
template<auto Fn, typename R, typename A0, typename... Rest>
struct Invoker<Fn, R (*)(A0, Rest...)> {
  template<std::size_t... Is>
  static oop dispatch(oop rcvr, oop* args, std::index_sequence<Is...>) {
    if constexpr (std::is_void_v<R>) {
      Fn(from_oop<A0>(rcvr), from_oop<Rest>(args[Is])...);
      return smiOop_zero;
    } else {
      return to_oop(Fn(from_oop<A0>(rcvr), from_oop<Rest>(args[Is])...));
    }
  }
  static oop call(oop rcvr, oop* args, int32) {
    return dispatch(rcvr, args, std::index_sequence_for<Rest...>{});
  }
  static constexpr fntype trampoline() { return &call; }
};

} // namespace wasm_prim_detail

template<auto Fn>
constexpr fntype wasm_prim_trampoline() {
  return wasm_prim_detail::Invoker<Fn>::trampoline();
}

# endif // PRIM_TRAMPOLINE_WASM_HH
