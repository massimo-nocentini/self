/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# ifdef INTERFACE_PRAGMAS
  # pragma interface
# endif

// Runtime definitions for WASM_ARCH.

extern "C" {
  void volatile ContinueAfterReturnTrap(oop result, char* pc, char* sp);
  inline bool is_Self_return_address(char*) { return false; }
}

extern char* SendDIMessage_stub_returnPC;

extern char* byte_map_base;
inline void  Set_Byte_Map_Base(char* base) { byte_map_base = base; }
inline char* Byte_Map_Base()               { return byte_map_base; }

inline void FlushRegisterWindows() {}

extern char* SPLimit;
void  setSPLimit(char* m);
char* currentSPLimit();

# define first_inst_addr(fnPtr)  ((char*)(fnPtr))

inline void* save1Arg(void* x) { return x; }

# define SaveNonVolRegsAndCall0( fn )                 ( fn() )
# define SaveNonVolRegsAndCall3( fn, a, b, c )        ( fn((a), (b), (c)) )
# define SaveNonVolRegsAndCall4( fn, a, b, c, d )     ( fn((a), (b), (c), (d)) )
# define SaveNonVolRegsAndCall5( fn, a, b, c, d, e )  ( fn((a), (b), (c), (d), (e)) )

inline bool fastPreemptionCheck() {
  return (char*)currentFrame() <= (char*)currentSPLimit();
}

const int32 SelfStackLimit = 256 * 1024;

void wasm_invalidate_lookup_caches();
