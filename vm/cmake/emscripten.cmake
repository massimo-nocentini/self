#!/usr/bin/env cmake
#
# Emscripten / WebAssembly platform configuration for the Self VM.
#

set(SELF_PREFIX_PREFIX_THRESHOLD_INIT "35")

set(WASM_INITIAL_MEMORY "64MB" CACHE STRING "Initial WebAssembly linear memory size")
set(WASM_MAXIMUM_MEMORY "1536MB" CACHE STRING "Maximum WebAssembly linear memory size (must stay < 2 GiB for bit-31 GC marks)")
set(WASM_STACK_SIZE "4MB" CACHE STRING "WebAssembly C stack size")
set(WASM_SLICE_MS "20" CACHE STRING "Default cooperative VM timeslice in milliseconds")
set(WASM_STAGE_DIR "${CMAKE_BINARY_DIR}/.." CACHE PATH "Staging root for node/ and web/ outputs")

list(APPEND _defines
  GLUE_CHECKSUM=0
  DISABLE_FLAT_PROFILE
  WASM_DEFAULT_SLICE_MS=${WASM_SLICE_MS}
)

# C++17 is required for compile-time primitive trampoline deduction (PRIM_FN),
# while suppressing legacy C++98 warnings from the 1990s Self codebase.
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

list(APPEND _flags
  -fwrapv
  -Wno-register
  -Wno-writable-strings
  -Wno-deprecated-declarations
  -Wno-c++11-narrowing
)

set(_wasm_exported_functions
  "_main"
  "_malloc"
  "_free"
  "_vm_resume"
  "_vm_wakeup_ms"
  "_vm_signal"
  "_vm_set_slice_ms"
  "_vm_dump_stacks"
  "_vm_stdin_push"
  "_vm_stdin_eof"
  "_vm_stdin_pending"
  "_vm_exit_code"
  "_vm_eval_string"
  "_web_display_flush_ptr"
  "_web_display_flush_len"
  "_web_display_flush_consume"
  "_web_display_push_event"
  "_web_display_set_size"
  "_web_display_set_font_widths"
  "_web_clipboard_push"
  "_web_clipboard_dirty"
  "_web_clipboard_ptr"
  "_web_clipboard_len"
  "_web_clipboard_consume"
)
string(JOIN "," _wasm_exports_csv ${_wasm_exported_functions})

set(_wasm_common_link_flags
  "-sWASM=1"
  "-sINITIAL_MEMORY=${WASM_INITIAL_MEMORY}"
  "-sMAXIMUM_MEMORY=${WASM_MAXIMUM_MEMORY}"
  "-sALLOW_MEMORY_GROWTH=1"
  "-sSTACK_SIZE=${WASM_STACK_SIZE}"
  "-sEXIT_RUNTIME=0"
  "-sSUPPORT_LONGJMP=0"
  "-sALLOW_TABLE_GROWTH=0"
  "-sEXPORTED_FUNCTIONS=[${_wasm_exports_csv}]"
  "-sEXPORTED_RUNTIME_METHODS=['ccall','cwrap','callMain','UTF8ToString','stringToUTF8','lengthBytesUTF8','HEAPU8','HEAP32','HEAPU32','FS']"
  "-Wl,--fatal-warnings"
)

# Node CLI link flags (executable target `Self`)
set(_wasm_node_pre_js  "${CMAKE_SOURCE_DIR}/packaging/emscripten/node/node-pre.js")
set(_wasm_node_post_js "${CMAKE_SOURCE_DIR}/packaging/emscripten/node/node-pump.js")

set(_wasm_node_link_flags
  ${_wasm_common_link_flags}
  "-sENVIRONMENT=node"
  "-sNODERAWFS=1"
  "--pre-js=${_wasm_node_pre_js}"
  "--post-js=${_wasm_node_post_js}"
)

# Browser / Web Worker link flags (executable target `SelfWeb`)
# Zero pthreads, zero SharedArrayBuffer, zero COOP/COEP headers.
set(_wasm_web_link_flags
  ${_wasm_common_link_flags}
  "-sENVIRONMENT=web,worker"
  "-sMODULARIZE=1"
  "-sEXPORT_NAME=createSelfModule"
  "-sFORCE_FILESYSTEM=1"
)

string(JOIN " " _wasm_node_link_str ${_wasm_node_link_flags})
string(JOIN " " _wasm_web_link_str  ${_wasm_web_link_flags})

macro(setup_target target)
  setup_target_common(${target})
  if("${target}" STREQUAL "Self")
    set_target_properties(${target} PROPERTIES
      SUFFIX ".js"
      LINK_FLAGS "${_wasm_node_link_str}"
    )
  elseif("${target}" STREQUAL "SelfWeb")
    set_target_properties(${target} PROPERTIES
      SUFFIX ".js"
      LINK_FLAGS "${_wasm_web_link_str}"
    )
  endif()
endmacro()

macro(include_prefix_header target file)
  # Handled via generated incls/_*.cpp.incl files (matching linux.cmake).
endmacro()
