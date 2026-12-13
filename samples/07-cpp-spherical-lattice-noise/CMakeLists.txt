# @provenance new
#
# Standalone C++17 build of the spherical lattice noise library and its tests.
# Use the presets (CMakePresets.json): msvc, clang-cl and clang-cl-asan. Each preset
# configures its own build directory under build/.

cmake_minimum_required(VERSION 3.25)
# C is enabled only for the generator_guards test, which compiles the C99 vector
# generator (tests/vectors/generate_splitmix64_vectors.c) against a test-only stand-in.
project(lattice_noise LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(LATTICE_NOISE_WARNINGS_AS_ERRORS "Treat compiler warnings as errors" ON)
option(LATTICE_NOISE_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer (clang-cl only)" OFF)

if(NOT MSVC)
  message(FATAL_ERROR "This sample is verified on Windows with MSVC and clang-cl only (Visual Studio generator).")
endif()

set(LATTICE_NOISE_IS_CLANG_CL OFF)
if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang" AND CMAKE_CXX_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC")
  set(LATTICE_NOISE_IS_CLANG_CL ON)
endif()

# One identifier per toolchain, used to select the per-toolchain float goldens.
if(LATTICE_NOISE_IS_CLANG_CL)
  set(LATTICE_NOISE_TOOLCHAIN_ID "clang-cl-${CMAKE_CXX_COMPILER_VERSION}")
elseif(CMAKE_CXX_COMPILER_ID STREQUAL "MSVC")
  string(REGEX MATCH "^[0-9]+\\.[0-9]+" _msvc_major_minor "${CMAKE_CXX_COMPILER_VERSION}")
  set(LATTICE_NOISE_TOOLCHAIN_ID "msvc-${_msvc_major_minor}")
else()
  set(LATTICE_NOISE_TOOLCHAIN_ID "unsupported-${CMAKE_CXX_COMPILER_ID}")
endif()
message(STATUS "lattice_noise toolchain id: ${LATTICE_NOISE_TOOLCHAIN_ID}")

# /fp:precise is the MSVC and clang-cl default; it is stated so that no preset can
# silently change the floating-point model the goldens are pinned to.
add_compile_options(/W4 /fp:precise $<$<COMPILE_LANGUAGE:CXX>:/permissive->)
if(LATTICE_NOISE_WARNINGS_AS_ERRORS)
  add_compile_options(/WX)
endif()

if(LATTICE_NOISE_SANITIZE)
  if(NOT LATTICE_NOISE_IS_CLANG_CL)
    message(FATAL_ERROR "LATTICE_NOISE_SANITIZE requires clang-cl (the clang-cl-asan preset).")
  endif()
  # Non-recoverable UBSan, so a finding fails the test instead of only printing.
  # The sanitizers apply to the C++ library and tests only. The C targets are the
  # generator_guards helpers, which test the dev-only vector generator's refusals, not
  # the library; they are built and linked without the sanitizer runtime.
  add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:-fsanitize=address,undefined;-fno-sanitize-recover=all;/Zi;/Oy->")
  # The MSVC STL's container-overflow annotations need stl_asan.lib, which ships only
  # with Visual Studio's optional MSVC AddressSanitizer component. They are disabled so
  # that the preset does not depend on that component. ASan still detects heap, stack
  # and global buffer overflows and use-after-free; only the annotation of unused
  # std::vector and std::string capacity is lost.
  add_compile_definitions(_DISABLE_STL_ANNOTATION)
  # The sanitizer runtime libraries live beside the compiler:
  # <LLVM>/lib/clang/<major>/lib/windows.
  get_filename_component(_llvm_bin "${CMAKE_CXX_COMPILER}" DIRECTORY)
  string(REGEX MATCH "^[0-9]+" _clang_major "${CMAKE_CXX_COMPILER_VERSION}")
  set(LATTICE_NOISE_SANITIZER_RUNTIME_DIR "${_llvm_bin}/../lib/clang/${_clang_major}/lib/windows")
  message(STATUS "lattice_noise sanitizer runtime directory: ${LATTICE_NOISE_SANITIZER_RUNTIME_DIR}")
  # STATIC sanitizer runtime with the static C runtime (/MT). The dynamic runtime of
  # LLVM 19 cannot hot-patch some functions of the system C runtime DLL on current
  # Windows builds ("interception_win: unhandled instruction"), and the test process
  # then crashes before main. Linking the C runtime statically avoids patching it.
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")
  add_link_options("$<$<LINK_LANGUAGE:CXX>:/DEBUG;/INCREMENTAL:NO;/LIBPATH:${LATTICE_NOISE_SANITIZER_RUNTIME_DIR};/WHOLEARCHIVE:clang_rt.asan-x86_64.lib;/WHOLEARCHIVE:clang_rt.asan_cxx-x86_64.lib>")
endif()

add_library(lattice_noise STATIC
  src/hash.cpp
  src/torus_noise.cpp
  src/sphere_noise.cpp)
target_include_directories(lattice_noise PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

enable_testing()
add_subdirectory(tests)
