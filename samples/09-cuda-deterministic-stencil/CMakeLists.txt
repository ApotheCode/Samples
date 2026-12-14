# @provenance sanitised-adaptation
# @origin native-simulation-codebase
# @changes M-09-28, M-09-34
#
# Deterministic CUDA advection-diffusion stencil, its serial CPU reference and their tests.
# Presets (CMakePresets.json): cpu (no CUDA; any machine), cuda (kernels and GPU tests) and
# cuda-mutants (used only by tests/run_gpu_suite.py for the mutation round). Each preset
# configures its own build directory under build/.
#
# The CMake code is portable (MSVC, GCC and Clang host compilers; any generator), but only
# Windows x64 with MSVC and the Visual Studio generator is verified.

cmake_minimum_required(VERSION 3.25)
project(tracer_stencil LANGUAGES CXX)

option(TRACER_STENCIL_ENABLE_CUDA "Build the CUDA kernels and the GPU tests" ON)
option(TRACER_STENCIL_WARNINGS_AS_ERRORS "Treat compiler warnings as errors" ON)
set(TRACER_STENCIL_MUTANTS_DIR "" CACHE PATH
  "Mutation round only: a directory with one subdirectory per mutant, each holding tracer_stencil/stencil_kernels.cuh")

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Host floating point: the serial reference must round every operation once, in program
# order. MSVC: /fp:precise does not contract a*b+c (VS 2022 and later). GCC and Clang:
# -ffp-contract=off, because GCC contracts by default on targets with FMA instructions.
if(MSVC)
  add_compile_options($<$<COMPILE_LANGUAGE:CXX>:/W4> $<$<COMPILE_LANGUAGE:CXX>:/permissive->
                      $<$<COMPILE_LANGUAGE:CXX>:/fp:precise> $<$<COMPILE_LANGUAGE:CXX>:/utf-8>)
  if(TRACER_STENCIL_WARNINGS_AS_ERRORS)
    add_compile_options($<$<COMPILE_LANGUAGE:CXX>:/WX>)
  endif()
else()
  add_compile_options($<$<COMPILE_LANGUAGE:CXX>:-Wall> $<$<COMPILE_LANGUAGE:CXX>:-Wextra> $<$<COMPILE_LANGUAGE:CXX>:-ffp-contract=off>)
  if(TRACER_STENCIL_WARNINGS_AS_ERRORS)
    add_compile_options($<$<COMPILE_LANGUAGE:CXX>:-Werror>)
  endif()
endif()

if(TRACER_STENCIL_ENABLE_CUDA)
  # Fail early, with a clear message, rather than inside CMake's CUDA compiler test. The CUDA
  # build needs a toolkit this generator can use (with the Visual Studio generator, the
  # toolkit's Visual Studio integration). An NVIDIA driver alone is not enough.
  include(CheckLanguage)
  check_language(CUDA)
  if(NOT CMAKE_CUDA_COMPILER)
    message(FATAL_ERROR "tracer_stencil: no usable CUDA toolkit was found for this generator. "
      "The cuda presets need CUDA 12.8 or later (with its Visual Studio integration when the "
      "Visual Studio generator is used). The cpu preset builds without CUDA.")
  endif()
  # Real architectures to build for, unless the caller chose (for example "native").
  # 120 covers the GPU this sample is verified on; the others are common current targets.
  # Architecture 120 needs CUDA 12.8 or later, so the default list is used only with one.
  if(NOT DEFINED CMAKE_CUDA_ARCHITECTURES)
    execute_process(COMMAND "${CMAKE_CUDA_COMPILER}" --version
      OUTPUT_VARIABLE _tracer_nvcc_out ERROR_VARIABLE _tracer_nvcc_out RESULT_VARIABLE _tracer_nvcc_rc)
    string(REGEX MATCH "release ([0-9]+\\.[0-9]+)" _tracer_nvcc_release "${_tracer_nvcc_out}")
    set(_tracer_nvcc_version "${CMAKE_MATCH_1}")
    if(NOT _tracer_nvcc_rc EQUAL 0 OR _tracer_nvcc_version STREQUAL "")
      message(FATAL_ERROR "tracer_stencil: could not read the CUDA release from '${CMAKE_CUDA_COMPILER} --version'.")
    endif()
    if(_tracer_nvcc_version VERSION_LESS 12.8)
      message(FATAL_ERROR "tracer_stencil: CUDA ${_tracer_nvcc_version} found; the default architecture "
        "list includes 120, which needs CUDA 12.8 or later. Install CUDA 12.8 or later, or set "
        "CMAKE_CUDA_ARCHITECTURES to architectures this toolkit supports (not verified).")
    endif()
    message(STATUS "tracer_stencil CUDA toolkit release: ${_tracer_nvcc_version}")
    set(CMAKE_CUDA_ARCHITECTURES 75 86 89 120)
  endif()
  enable_language(CUDA)
  set(CMAKE_CUDA_STANDARD 17)
  set(CMAKE_CUDA_STANDARD_REQUIRED ON)
  set(CMAKE_CUDA_EXTENSIONS OFF)
  # nvcc's defaults are kept, including --fmad=true (contraction); the GPU-vs-CPU tolerance
  # is derived for it. The host compiler sees the same warning level as the C++ code.
  if(MSVC)
    add_compile_options($<$<COMPILE_LANGUAGE:CUDA>:-Xcompiler=/W4,/utf-8>)
    # The static CUDA runtime names the static C runtime as a default library; the targets
    # use the dynamic one (/MD), so the static one is excluded (linker warning LNK4098).
    # Applied to every target of a CUDA build; none of them uses the static C runtime.
    add_link_options(/NODEFAULTLIB:LIBCMT)
  else()
    add_compile_options($<$<COMPILE_LANGUAGE:CUDA>:-Xcompiler=-Wall,-Wextra>)
  endif()
  if(TRACER_STENCIL_WARNINGS_AS_ERRORS)
    add_compile_options($<$<COMPILE_LANGUAGE:CUDA>:-Werror=all-warnings>)
    if(MSVC)
      add_compile_options($<$<COMPILE_LANGUAGE:CUDA>:-Xcompiler=/WX>)
    else()
      add_compile_options($<$<COMPILE_LANGUAGE:CUDA>:-Xcompiler=-Werror>)
    endif()
  endif()
  message(STATUS "tracer_stencil CUDA architectures: ${CMAKE_CUDA_ARCHITECTURES}")
endif()

# The serial reference: host C++ only, never compiled with the kernel header.
add_library(tracer_stencil_reference STATIC src/reference.cpp)
target_include_directories(tracer_stencil_reference PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

enable_testing()
add_subdirectory(tests)
