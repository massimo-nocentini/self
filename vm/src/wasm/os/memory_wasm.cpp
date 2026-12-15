/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_os_unix.cpp.incl"
# include <unistd.h>
# include <stdint.h>

// Emscripten heap layout for Self:
//  1. Pre-carve a low C-heap region (mallocTheGap) before Self allocates
//     new_gen and old_gen, so dlmalloc serves C-heap allocations below
//     the Self heap without fragmenting the address range between
//     new_gen and old_gen.
//  2. Allocate Self spaces monotonically upward via sbrk() aligned to
//     max(align, idealized_page_size), guaranteeing:
//       - new_gen->high_boundary <= old_gen->low_boundary (generation.cpp:303)
//       - card_size (128) alignment for rSet
//       - all heap addresses strictly below 2 GiB (bit-31 mark safety).

static bool wasm_mem_inited = false;
static const size_t WASM_C_HEAP_PREALLOC = 16 * 1024 * 1024; // 16 MiB C-heap pool

void wasm_memory_init() {
  if (wasm_mem_inited) return;
  wasm_mem_inited = true;

  // Give dlmalloc a contiguous pool below Self's sbrk-carved generations.
  void* gap = ::malloc(WASM_C_HEAP_PREALLOC);
  if (gap) {
    ::free(gap);
  }
}

bool OS::is_directed_allocation_supported() {
  return false;
}

char* OS::allocate_heap_aligned(caddr_t desiredAddress,
                                int32 size, int32 align, const char* name,
                                bool mustAllocate) {
  Unused(desiredAddress);
  if (!wasm_mem_inited) wasm_memory_init();

  uint32 effective_align = (uint32)align;
  if (effective_align < (uint32)idealized_page_size)
    effective_align = (uint32)idealized_page_size;

  // Query current break and align upward.
  void* cur = ::sbrk(0);
  if (cur == (void*)-1) {
    if (mustAllocate) allocate_failed(name);
    return NULL;
  }

  uintptr_t cur_addr = (uintptr_t)cur;
  uintptr_t aligned_addr = (cur_addr + effective_align - 1) & ~((uintptr_t)effective_align - 1);
  size_t pad = aligned_addr - cur_addr;
  size_t total = pad + (size_t)size;

  // Enforce Self's bit-31 GC mark invariant (< 2 GiB).
  if (aligned_addr + (size_t)size >= 0x80000000UL) {
    if (mustAllocate) allocate_failed(name);
    return NULL;
  }

  void* base = ::sbrk((intptr_t)total);
  if (base == (void*)-1) {
    if (mustAllocate) allocate_failed(name);
    return NULL;
  }

  assert((uintptr_t)base == cur_addr, "unexpected sbrk drift in single-threaded wasm");
  return (char*)aligned_addr;
}
