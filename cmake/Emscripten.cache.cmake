# Initial CMake cache for the Emscripten (WebAssembly) build of the Self VM.
#
# Usage (automated by `make wasm` in GNUmakefile):
#   emcmake cmake -S . -B build-wasm/cmake \
#     -DSELF_MAKEDEPS_EXE=<abs>/build-wasm/host/makeDeps \
#     -C cmake/Emscripten.cache.cmake
#   cmake --build build-wasm/cmake

set(CMAKE_BUILD_TYPE "Release" CACHE STRING "Choose the type of build.")
set(SELF_X11 OFF CACHE BOOL "Select whether to build Self with X11 Platform windows" FORCE)
set(SELF_XFT OFF CACHE BOOL "Select whether to build Self with fontconfig font support" FORCE)
set(SELF_QUARTZ OFF CACHE BOOL "Select whether to build Self with Quartz Platform windows" FORCE)
set(SELF_PHKMALLOC OFF CACHE BOOL "Select whether to build Self with PHK malloc" FORCE)

# wasm32 matches Self's native 32-bit oop/word representation directly.
set(EMSCRIPTEN_SYSTEM_PROCESSOR "wasm32" CACHE STRING "Emscripten target processor" FORCE)
