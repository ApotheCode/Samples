# @provenance sanitised-adaptation
# @origin native-simulation-codebase
# @changes M-09-27
#
# CTest tests (sample.json expectedTests):
#   cpu preset:  6 = five CPU reference tests + portability_lint
#   cuda preset: 7 = the same six + gpu_parity
# The mutation round and the compute-sanitizer round are driven by tests/run_gpu_suite.py.

# Synthetic cases, shared by the CPU tests and the GPU harness (host C++).
add_library(tracer_stencil_cases STATIC cases.cpp)
target_include_directories(tracer_stencil_cases PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(tracer_stencil_cases PUBLIC tracer_stencil_reference)

add_executable(cpu_reference_tests cpu_reference_tests.cpp reference_variant.cpp)
target_link_libraries(cpu_reference_tests PRIVATE tracer_stencil_cases)

foreach(_t closed_forms variant_controls blend_order fma_bound growth)
  add_test(NAME cpu_${_t} COMMAND cpu_reference_tests ${_t})
endforeach()

# No drive-letter path, toolkit install path or user directory in the sample's code.
add_test(NAME portability_lint
  COMMAND ${CMAKE_COMMAND} -DSAMPLE_ROOT=${PROJECT_SOURCE_DIR} -P ${CMAKE_CURRENT_SOURCE_DIR}/portability_lint.cmake)

if(TRACER_STENCIL_ENABLE_CUDA)
  add_executable(gpu_parity_tests gpu_parity_tests.cu)
  target_link_libraries(gpu_parity_tests PRIVATE tracer_stencil_cases)
  add_test(NAME gpu_parity COMMAND gpu_parity_tests --repeats 10)

  # Mutation round: one executable per mutant directory. The mutant directory is searched
  # before include/, so its copy of tracer_stencil/stencil_kernels.cuh shadows the real one.
  # Only the harness is recompiled; the reference and the cases are linked unchanged.
  if(TRACER_STENCIL_MUTANTS_DIR)
    file(GLOB _mutants LIST_DIRECTORIES true RELATIVE ${TRACER_STENCIL_MUTANTS_DIR} ${TRACER_STENCIL_MUTANTS_DIR}/*)
    list(SORT _mutants)
    foreach(_m IN LISTS _mutants)
      if(IS_DIRECTORY ${TRACER_STENCIL_MUTANTS_DIR}/${_m} AND EXISTS ${TRACER_STENCIL_MUTANTS_DIR}/${_m}/tracer_stencil/stencil_kernels.cuh)
        add_executable(gpu_parity_${_m} gpu_parity_tests.cu)
        target_include_directories(gpu_parity_${_m} BEFORE PRIVATE ${TRACER_STENCIL_MUTANTS_DIR}/${_m})
        target_link_libraries(gpu_parity_${_m} PRIVATE tracer_stencil_cases)
        set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${TRACER_STENCIL_MUTANTS_DIR}/${_m}/tracer_stencil/stencil_kernels.cuh)
      endif()
    endforeach()
    message(STATUS "tracer_stencil mutants: ${_mutants}")
  endif()
endif()
