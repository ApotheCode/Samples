# @provenance new
#
# CTest test generator_guards (run with cmake -P). The SplitMix64 vector generator,
# tests/vectors/generate_splitmix64_vectors.c, must hash exactly the file it
# includes. tests/CMakeLists.txt builds it three times against the test-only
# stand-in tests/vectors/guard_test_reference.c:
#   RELATIVE_EXE    relative SPLITMIX64_REFERENCE, correct hash: must be refused;
#   WRONG_HASH_EXE  absolute path, wrong (well-formed) hash:    must be refused;
#   ABSOLUTE_EXE    absolute path, correct hash:                 must run.
# A refusal is exit code 1 with nothing on standard output. The third case is the
# positive control: it shows that the refusals come from the guards, not from a
# generator that cannot run at all.
#
# Usage: cmake -DRELATIVE_EXE=... -DWRONG_HASH_EXE=... -DABSOLUTE_EXE=...
#              -DREFERENCE_SHA256=<sha256 of the stand-in> -P tests/generator_guards.cmake

cmake_minimum_required(VERSION 3.25)

foreach(_v RELATIVE_EXE WRONG_HASH_EXE ABSOLUTE_EXE REFERENCE_SHA256)
  if(NOT DEFINED ${_v} OR "${${_v}}" STREQUAL "")
    message(FATAL_ERROR "${_v} is not set")
  endif()
endforeach()

execute_process(COMMAND "${RELATIVE_EXE}" RESULT_VARIABLE _rc OUTPUT_VARIABLE _out ERROR_VARIABLE _err)
if(NOT _rc STREQUAL "1" OR NOT _out STREQUAL "" OR NOT _err MATCHES "must be an absolute path")
  message(FATAL_ERROR "relative reference path was not refused (exit '${_rc}', ${_out} | ${_err})")
endif()
message("guard relative-path: refused (exit 1, no output): ${_err}")

execute_process(COMMAND "${WRONG_HASH_EXE}" RESULT_VARIABLE _rc OUTPUT_VARIABLE _out ERROR_VARIABLE _err)
if(NOT _rc STREQUAL "1" OR NOT _out STREQUAL "" OR NOT _err MATCHES "does not equal the declared")
  message(FATAL_ERROR "wrong reference hash was not refused (exit '${_rc}', ${_out} | ${_err})")
endif()
message("guard wrong-hash: refused (exit 1, no output): ${_err}")

execute_process(COMMAND "${ABSOLUTE_EXE}" RESULT_VARIABLE _rc OUTPUT_VARIABLE _out ERROR_VARIABLE _err)
string(REPLACE "\r" "" _out "${_out}")
if(NOT _rc STREQUAL "0")
  message(FATAL_ERROR "positive control failed: absolute path with the correct hash exited '${_rc}' (${_err})")
endif()
if(NOT _out MATCHES "\n# source-sha256 ${REFERENCE_SHA256}\n")
  message(FATAL_ERROR "positive control did not record the stand-in's SHA-256 ${REFERENCE_SHA256}")
endif()
# The stand-in's next() counts up from the state, so state 0 gives outputs 1 to 4.
if(NOT _out MATCHES "\n0000000000000000 0000000000000001 0000000000000002 0000000000000003 0000000000000004\n")
  message(FATAL_ERROR "positive control did not print the stand-in's outputs from the state it set")
endif()
message("guard positive control: ran, recorded the stand-in's SHA-256 and printed its outputs")
message("GENERATOR-GUARDS: OK")
