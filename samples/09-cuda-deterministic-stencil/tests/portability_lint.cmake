# @provenance new
#
# Fails if any code or build file of the sample names a machine-specific location: a
# drive-letter path, a toolkit install directory or a user profile directory. The CUDA
# toolkit and compute-sanitizer must be found through CMake, PATH or CUDA_PATH, never
# through a hard-coded path.
#
# Usage: cmake -DSAMPLE_ROOT=<sample directory> -P portability_lint.cmake
#
# Negative control: before scanning, the patterns must match each line of a built-in list
# of machine-specific examples and must not match a list of portable ones, so an emptied or
# broken pattern fails the test instead of passing vacuously.

if(NOT SAMPLE_ROOT)
  message(FATAL_ERROR "SAMPLE_ROOT is not set")
endif()

# Each pattern is built from pieces so that this file does not match itself.
set(_drive "(^|[^A-Za-z0-9_])[A-Za-z]:[\\\\/][A-Za-z]")
set(_toolkit "GPU Computing" " Toolkit")
string(CONCAT _toolkit ${_toolkit})
set(_progfiles "Program" " Files")
string(CONCAT _progfiles ${_progfiles})
set(_users "[\\\\/]Us" "ers[\\\\/]")
string(CONCAT _users ${_users})
set(_unixcuda "/usr/local/cu" "da")
string(CONCAT _unixcuda ${_unixcuda})
set(_patterns "${_drive}" "${_toolkit}" "${_progfiles}" "${_users}" "${_unixcuda}")

function(_matches_any text out)
  set(_hit "")
  foreach(_p IN LISTS _patterns)
    if(text MATCHES "${_p}")
      set(_hit "${_p}")
      break()
    endif()
  endforeach()
  set(${out} "${_hit}" PARENT_SCOPE)
endfunction()

# Negative control.
set(_bad_examples)
string(CONCAT _e1 "D" ":/tools/bin/nvcc")
string(CONCAT _e2 "SANITIZER = " "${_progfiles}" "/NVIDIA")
string(CONCAT _e3 "home" "/Us" "ers/someone/project")
string(CONCAT _e4 "${_unixcuda}" "/bin")
list(APPEND _bad_examples "${_e1}" "${_e2}" "${_e3}" "${_e4}")
foreach(_e IN LISTS _bad_examples)
  _matches_any("${_e}" _hit)
  if(NOT _hit)
    message(FATAL_ERROR "portability_lint: negative control failed: no pattern matches '${_e}'")
  endif()
endforeach()
foreach(_ok "cmake --preset cuda" "shutil.which(\"compute-sanitizer\")" "a::b(x) // 1:2 ratio" "COMPILER:\\w+=(.+)")
  _matches_any("${_ok}" _hit)
  if(_hit)
    message(FATAL_ERROR "portability_lint: control failed: pattern '${_hit}' matches portable text '${_ok}'")
  endif()
endforeach()

file(GLOB_RECURSE _files LIST_DIRECTORIES false
  "${SAMPLE_ROOT}/include/*" "${SAMPLE_ROOT}/src/*" "${SAMPLE_ROOT}/tests/*")
list(APPEND _files "${SAMPLE_ROOT}/CMakeLists.txt" "${SAMPLE_ROOT}/CMakePresets.json" "${SAMPLE_ROOT}/sample.json")
set(_count 0)
set(_bad 0)
foreach(_f IN LISTS _files)
  if(NOT EXISTS "${_f}")
    message(FATAL_ERROR "portability_lint: ${_f} is missing")
  endif()
  math(EXPR _count "${_count} + 1")
  file(STRINGS "${_f}" _lines)
  foreach(_l IN LISTS _lines)
    _matches_any("${_l}" _hit)
    if(_hit)
      file(RELATIVE_PATH _rel "${SAMPLE_ROOT}" "${_f}")
      string(SUBSTRING "${_l}" 0 120 _shown)
      message(SEND_ERROR "portability_lint: ${_rel}: '${_shown}' matches '${_hit}'")
      math(EXPR _bad "${_bad} + 1")
    endif()
  endforeach()
endforeach()
if(_count LESS 10)
  message(FATAL_ERROR "portability_lint: only ${_count} files found under ${SAMPLE_ROOT}")
endif()
if(_bad GREATER 0)
  message(FATAL_ERROR "portability_lint: ${_bad} machine-specific location(s)")
endif()
message(STATUS "portability_lint: ${_count} files clean; negative control passed")
