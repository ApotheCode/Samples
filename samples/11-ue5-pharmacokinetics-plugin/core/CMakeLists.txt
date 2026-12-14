# @provenance new
#
# Standalone C++17 build of the one-compartment kinetics core and its tests.
# Use the presets (CMakePresets.json beside this file): msvc and clang-cl. Each
# preset configures its own build directory under the sample's build/ directory.

cmake_minimum_required(VERSION 3.25)
project(kinetics_core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(KINETICS_WARNINGS_AS_ERRORS "Treat compiler warnings as errors" ON)

if(NOT MSVC)
  message(FATAL_ERROR "This sample is verified on Windows with MSVC and clang-cl only (Visual Studio generator).")
endif()

# /fp:precise is the MSVC and clang-cl default; it is stated so that no preset can
# silently enable value-changing floating-point optimisations.
add_compile_options(/W4 /fp:precise /permissive-)
if(KINETICS_WARNINGS_AS_ERRORS)
  add_compile_options(/WX)
endif()

add_library(kinetics_core STATIC src/one_compartment.cpp)
target_include_directories(kinetics_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

enable_testing()
add_subdirectory(tests)
