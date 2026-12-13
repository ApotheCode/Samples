# @provenance new
#
# CTest test sanitizer_canary (sanitizer build only; run with cmake -P). It proves
# that AddressSanitizer and UndefinedBehaviorSanitizer are live in the test binary,
# so that a clean sanitizer run cannot be vacuous. Each canary commits a deliberate
# defect (a heap buffer overflow, a signed integer overflow). The process must stop
# with a non-zero exit code AND leave the matching sanitizer report in a fresh log
# directory under the build tree. Reports go to log files, not to the console, so
# the sanitizer test step's forbidden-output scan still applies to the real tests.
#
# Usage: cmake -DTEST_EXE=<lattice_noise_tests> -DLOG_ROOT=<directory in the build tree> -P sanitizer_canary.cmake

cmake_minimum_required(VERSION 3.25)

foreach(_var TEST_EXE LOG_ROOT)
  if(NOT DEFINED ${_var})
    message(FATAL_ERROR "${_var} is not set")
  endif()
endforeach()

# A new directory for every run, so a report left by an earlier run cannot satisfy this one.
string(TIMESTAMP _stamp "%Y%m%dT%H%M%S" UTC)
string(RANDOM LENGTH 12 ALPHABET 0123456789abcdef _tag)
set(_dir "${LOG_ROOT}/${_stamp}-${_tag}")
if(EXISTS "${_dir}")
  message(FATAL_ERROR "log directory already exists: ${_dir}")
endif()
file(MAKE_DIRECTORY "${_dir}")

function(run_canary kind expected)
  # log_path is relative to the working directory: a drive-letter path would contain a
  # colon, which is the separator between sanitizer options.
  set(ENV{ASAN_OPTIONS} "halt_on_error=1:detect_leaks=0:log_path=${kind}")
  set(ENV{UBSAN_OPTIONS} "halt_on_error=1:print_stacktrace=1:log_path=${kind}")
  execute_process(COMMAND "${TEST_EXE}" --sanitizer-canary ${kind} 1 WORKING_DIRECTORY "${_dir}"
    RESULT_VARIABLE _rc OUTPUT_VARIABLE _out ERROR_VARIABLE _err TIMEOUT 120)
  file(GLOB _logs "${_dir}/${kind}*")
  set(_text "")
  foreach(_log IN LISTS _logs)
    file(READ "${_log}" _t)
    string(APPEND _text "${_t}")
  endforeach()
  if(_rc STREQUAL "0")
    message(FATAL_ERROR "canary ${kind} exited 0: the sanitizer did not stop the deliberate defect (${_out})")
  endif()
  if(NOT _text MATCHES "${expected}")
    message(FATAL_ERROR "canary ${kind} exited with '${_rc}' but left no '${expected}' report in ${_dir}")
  endif()
  message("canary ${kind}: stopped (exit '${_rc}'), and the expected '${expected}' report is in its log file")
endfunction()

run_canary(asan "heap-buffer-overflow")
run_canary(ubsan "signed integer overflow")
message("SANITIZER-CANARY: OK")
