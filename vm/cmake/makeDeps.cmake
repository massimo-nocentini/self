#!/usr/bin/env cmake

# sets ${SELF_PREFIX_HEADER}

set(SELF_MAKEDEPS_EXE "" CACHE FILEPATH "Prebuilt host makeDeps executable for cross-compiling")

set(_orig_incldb ${SELF_BUILD_SUPPORT_DIR}/includeDB.in)
set(_incl_parent_dir ${CMAKE_BINARY_DIR})
set(_incl_dest_dir ${_incl_parent_dir}/incls)
set(_incldb ${CMAKE_BINARY_DIR}/includeDB)

if(SELF_MAKEDEPS_EXE)
  set(_makeDeps_cmd ${SELF_MAKEDEPS_EXE})
  set(_makeDeps_dep ${SELF_MAKEDEPS_EXE})
elseif(CMAKE_CROSSCOMPILING)
  message(FATAL_ERROR "Cross-compiling requires -DSELF_MAKEDEPS_EXE=/path/to/host/makeDeps")
else()
  set(makeDeps makeDeps)
  set(SRC_makeDeps ${SELF_BUILD_SUPPORT_DIR}/makeDeps.cpp)
  add_executable(${makeDeps} ${SRC_makeDeps})
  setup_target(${makeDeps})
  set_target_properties(${makeDeps} PROPERTIES FOLDER "${SELF_HELPER_FOLDER}")
  set(_makeDeps_cmd $<TARGET_FILE:${makeDeps}>)
  set(_makeDeps_dep ${makeDeps})
endif()



configure_file(${_orig_incldb} ${_incldb})

set(
  SELF_GENERATED_INLCUDE_FILES_DIR 
  "${_incl_dest_dir}"
  CACHE PATH
  "Path to the generated include files"
)


set(
  SELF_PREFIX_HEADER 
  ${SELF_GENERATED_INLCUDE_FILES_DIR}/_precompiled.hh
  CACHE PATH 
  "The directory where to find the glue files emitted by the primitiveMaker"
)
include_directories(${SELF_GENERATED_INLCUDE_FILES_DIR})


#
# to be compatible with old process:
#
#
set(SELF_PREFIX_PREFIX_THRESHOLD 
  ${SELF_PREFIX_PREFIX_THRESHOLD_INIT} # DO NOT SET ABVOE 20. Breaks X-includes!
  CACHE STRING
  "The minimum number of times for an include file to occur bein included to be included in the prefix header"
)


mark_as_advanced(SELF_GENERATED_INLCUDE_FILES_DIR SELF_PREFIX_HEADER SELF_PREFIX_PREFIX_THRESHOLD)


set(_incl_threshold -${SELF_PREFIX_PREFIX_THRESHOLD})

#
# HACK: for now, we only use the Prefix header as output,
# we have yet no way to know which headers are all produced.
#
add_custom_command(
  OUTPUT ${SELF_PREFIX_HEADER}
  COMMAND ${CMAKE_COMMAND} -E make_directory ${_incl_dest_dir}
  COMMAND ${_makeDeps_cmd} ${_incl_threshold} ${_incldb}
  DEPENDS ${_incldb} ${_makeDeps_dep}
  WORKING_DIRECTORY ${_incl_parent_dir}
)

add_custom_target(generate_incls DEPENDS ${SELF_PREFIX_HEADER})
set_target_properties(generate_incls PROPERTIES FOLDER "${SELF_HELPER_FOLDER}")