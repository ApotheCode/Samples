# @provenance new
#
# CTest test plugin_reuses_core (run with cmake -P). The engine plugin must compile
# the core's own sources and contain no model mathematics of its own, so that the
# plugin and the standalone tests exercise one implementation. It checks that:
#   - no file in the plugin is a copy of a core file (by name);
#   - the runtime module compiles core/src/one_compartment.cpp exactly once, through
#     its bridge translation unit, and its Build.cs locates the core and defines the
#     core's export hook;
#   - the runtime module's sources call no exponential, logarithm or power function
#     (engine or standard library), and call each core entry point they wrap.
# The automation-test module is exempt from the maths rule: it computes independent
# reference values. A negative control proves that the maths rule flags a planted
# engine call and a planted standard-library call.
#
# Usage: cmake -DPLUGIN_ROOT=<plugin directory> -P tests/plugin_reuses_core.cmake

cmake_minimum_required(VERSION 3.25)

if(NOT DEFINED PLUGIN_ROOT OR NOT EXISTS "${PLUGIN_ROOT}/Kinetics.uplugin")
  message(FATAL_ERROR "PLUGIN_ROOT does not name the plugin directory: ${PLUGIN_ROOT}")
endif()

set(MATHS_PATTERN "(FMath::(Exp|Loge|LogX|Log2|Pow)|std::(exp|expm1|log|log1p|pow)|(^|[^A-Za-z0-9_:.])(exp|expm1|log1p|pow)[ \t]*[(])")

function(maths_violations text label out_var)
  set(found "")
  string(REGEX MATCHALL "${MATHS_PATTERN}" hits "${text}")
  foreach(h IN LISTS hits)
    list(APPEND found "${label}: model mathematics in the adapter: ${h}")
  endforeach()
  set(${out_var} "${found}" PARENT_SCOPE)
endfunction()

# Negative control.
maths_violations("double C = C0 * FMath::Exp(-K * T);\nreturn std::expm1(-X) / X;\n" "negative-control" _control)
list(LENGTH _control _n_control)
if(_n_control LESS 2)
  message(FATAL_ERROR "negative control failed: flagged ${_n_control} of 2 planted calls (${_control})")
endif()

set(_errors "")
file(GLOB_RECURSE _all LIST_DIRECTORIES false "${PLUGIN_ROOT}/*")
foreach(_f IN LISTS _all)
  get_filename_component(_name "${_f}" NAME)
  if(_name MATCHES "^one_compartment[.]")
    list(APPEND _errors "copy of a core file inside the plugin: ${_f}")
  endif()
endforeach()

set(_module "${PLUGIN_ROOT}/Source/Kinetics")
file(GLOB_RECURSE _runtime LIST_DIRECTORIES false "${_module}/*.h" "${_module}/*.cpp")
list(LENGTH _runtime _n_runtime)
if(_n_runtime LESS 4)
  message(FATAL_ERROR "found only ${_n_runtime} runtime module sources under ${_module}")
endif()

set(_bridges 0)
set(_calls "")
foreach(_f IN LISTS _runtime)
  file(READ "${_f}" _text)
  file(RELATIVE_PATH _rel "${PLUGIN_ROOT}" "${_f}")
  string(REGEX MATCHALL "#[ \t]*include[ \t]*\"one_compartment[.]cpp\"" _inc "${_text}")
  list(LENGTH _inc _n_inc)
  math(EXPR _bridges "${_bridges} + ${_n_inc}")
  maths_violations("${_text}" "${_rel}" _v)
  list(APPEND _errors ${_v})
  string(REGEX MATCHALL "kinetics::(concentration_from_doses|concentration|peak|auc_to_infinity)[ \t]*[(]" _c "${_text}")
  list(APPEND _calls ${_c})
endforeach()
if(NOT _bridges EQUAL 1)
  list(APPEND _errors "the runtime module must include one_compartment.cpp exactly once (found ${_bridges})")
endif()
foreach(_entry concentration concentration_from_doses peak auc_to_infinity)
  set(_seen FALSE)
  foreach(_c IN LISTS _calls)
    if(_c MATCHES "^kinetics::${_entry}[ \t]*[(]")
      set(_seen TRUE)
    endif()
  endforeach()
  if(NOT _seen)
    list(APPEND _errors "the adapter does not call kinetics::${_entry}")
  endif()
endforeach()

file(READ "${_module}/Kinetics.Build.cs" _build)
foreach(_need "\"core\"" "PublicIncludePaths" "PrivateIncludePaths" "KINETICS_CORE_API=KINETICS_API")
  string(FIND "${_build}" "${_need}" _at)
  if(_at LESS 0)
    list(APPEND _errors "Kinetics.Build.cs does not contain ${_need}")
  endif()
endforeach()

list(LENGTH _errors _n_errors)
if(_n_errors GREATER 0)
  string(REPLACE ";" "\n  " _report "${_errors}")
  message(FATAL_ERROR "plugin does not reuse the core cleanly:\n  ${_report}")
endif()
message(STATUS "negative control flagged ${_n_control} planted calls")
message("PLUGIN-REUSES-CORE: OK runtime-sources=${_n_runtime} bridge-includes=${_bridges}")
