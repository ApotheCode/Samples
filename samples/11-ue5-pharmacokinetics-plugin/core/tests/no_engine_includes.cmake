# @provenance new
#
# CTest test no_engine_includes (run with cmake -P). The core must be standalone
# C++17: every #include must name an allowed standard header or one of the core's
# own headers, and no game-engine type, macro or framework name may appear in any
# core source or test. The one permitted export macro is the core's own
# KINETICS_CORE_API hook. A negative control first proves that the checker flags a
# planted engine include, type, macro and export macro, so the test cannot pass
# vacuously.
#
# Usage: cmake -DCORE_ROOT=<core directory> -P tests/no_engine_includes.cmake

cmake_minimum_required(VERSION 3.25)

if(NOT DEFINED CORE_ROOT)
  message(FATAL_ERROR "CORE_ROOT is not set")
endif()

set(STD_HEADERS cmath cstdarg cstddef cstdio cstring limits)

set(FORBIDDEN
  "CoreMinimal"
  "AutomationTest"
  "FMath::"
  "FORCEINLINE"
  "TArray<"
  "FString"
  "FName"
  "TCHAR"
  "TEXT[(]"
  "IMPLEMENT_[A-Z_]*(AUTOMATION|MODULE)"
  "EAutomationTestFlags"
  "UCLASS|USTRUCT|UENUM|UFUNCTION|UPROPERTY|GENERATED_BODY"
  "KINDA_SMALL_NUMBER|SMALL_NUMBER"
  "(^|[^A-Za-z0-9_])UE_[A-Z]"
  "(^|[^A-Za-z0-9_:])u?int(8|16|32|64)([^A-Za-z0-9_]|$)")

function(scan_text text label out_var)
  set(found "")
  string(REGEX MATCHALL "#[ \t]*include[ \t]*[^\r\n]*" incs "${text}")
  foreach(inc IN LISTS incs)
    string(REGEX REPLACE "^#[ \t]*include[ \t]*" "" tgt "${inc}")
    string(REGEX REPLACE "[ \t]*//.*$" "" tgt "${tgt}")
    string(STRIP "${tgt}" tgt)
    set(ok FALSE)
    if(tgt MATCHES "^<([A-Za-z0-9_.]+)>$")
      if(CMAKE_MATCH_1 IN_LIST STD_HEADERS)
        set(ok TRUE)
      endif()
    elseif(tgt MATCHES "^\"kinetics/[a-z0-9_]+[.]hpp\"$" OR tgt STREQUAL "\"test_support.hpp\"" OR tgt STREQUAL "\"reference_ode.hpp\"")
      set(ok TRUE)
    endif()
    if(NOT ok)
      list(APPEND found "${label}: disallowed include ${tgt}")
    endif()
  endforeach()
  foreach(pat IN LISTS FORBIDDEN)
    if(text MATCHES "${pat}")
      list(APPEND found "${label}: forbidden engine pattern '${pat}'")
    endif()
  endforeach()
  # Export macros: only the core's own hook.
  string(REGEX MATCHALL "[A-Z0-9_]+_API" apis "${text}")
  foreach(api IN LISTS apis)
    if(NOT api STREQUAL "KINETICS_CORE_API")
      list(APPEND found "${label}: engine export macro ${api}")
    endif()
  endforeach()
  list(LENGTH incs n_incs)
  set(${out_var} "${found}" PARENT_SCOPE)
  set(${out_var}_INCLUDES ${n_incs} PARENT_SCOPE)
endfunction()

# Negative control: a planted engine include, type, macro and export macro must all be flagged.
set(_planted "#include \"CoreMinimal.h\"\nstatic int32 Planted = 0;\nKINETICS_API FORCEINLINE double P(double X) { return FMath::Abs(X); }\n")
scan_text("${_planted}" "negative-control" _control)
list(LENGTH _control _n_control)
if(_n_control LESS 5)
  message(FATAL_ERROR "negative control failed: the checker flagged only ${_n_control} of 5 planted violations (${_control})")
endif()

file(GLOB_RECURSE _files LIST_DIRECTORIES false
  "${CORE_ROOT}/include/*.hpp" "${CORE_ROOT}/include/*.h"
  "${CORE_ROOT}/src/*.cpp" "${CORE_ROOT}/src/*.hpp" "${CORE_ROOT}/src/*.h"
  "${CORE_ROOT}/tests/*.cpp" "${CORE_ROOT}/tests/*.hpp" "${CORE_ROOT}/tests/*.h")

set(_violations "")
set(_n_files 0)
set(_n_includes 0)
foreach(_f IN LISTS _files)
  file(READ "${_f}" _text)
  file(RELATIVE_PATH _rel "${CORE_ROOT}" "${_f}")
  scan_text("${_text}" "${_rel}" _v)
  list(APPEND _violations ${_v})
  math(EXPR _n_files "${_n_files} + 1")
  math(EXPR _n_includes "${_n_includes} + ${_v_INCLUDES}")
endforeach()

if(_n_files LESS 9 OR _n_includes LESS 20)
  message(FATAL_ERROR "scanned only ${_n_files} files and ${_n_includes} include lines: the scan did not cover the sources")
endif()
list(LENGTH _violations _n_violations)
if(_n_violations GREATER 0)
  string(REPLACE ";" "\n  " _report "${_violations}")
  message(FATAL_ERROR "engine dependencies found:\n  ${_report}")
endif()
message(STATUS "negative control flagged ${_n_control} planted violations")
message("NO-ENGINE-INCLUDES: OK files=${_n_files} includes=${_n_includes}")
