# @provenance new
#
# Fourteen CTest tests in every build (sample.json expectedTests = 14): twelve
# behavioural tests in kinetics_tests, plus no_engine_includes and
# plugin_reuses_core, which are source checks run with cmake -P.

add_executable(kinetics_tests main.cpp analytic_checks.cpp continuity_checks.cpp ode_checks.cpp mutation_controls.cpp
  edge_case_checks.cpp)
target_link_libraries(kinetics_tests PRIVATE kinetics_core)

set(_kinetics_tests
  iv_bolus oral_absorption superposition invalid_input_refusal
  continuity_equal_rates regression_slow_elimination kernel_precision
  ode_cross_check integrator_convergence auc_quadrature mutation_controls
  zero_dose_and_route)
foreach(_t IN LISTS _kinetics_tests)
  add_test(NAME ${_t} COMMAND kinetics_tests ${_t})
endforeach()

# No engine headers, types or macros anywhere in the core's sources and tests.
add_test(NAME no_engine_includes
  COMMAND ${CMAKE_COMMAND} -DCORE_ROOT=${PROJECT_SOURCE_DIR} -P ${CMAKE_CURRENT_SOURCE_DIR}/no_engine_includes.cmake)

# The engine plugin compiles these core sources and contains no model mathematics of its own.
add_test(NAME plugin_reuses_core
  COMMAND ${CMAKE_COMMAND} -DPLUGIN_ROOT=${PROJECT_SOURCE_DIR}/../plugin/Kinetics
    -P ${CMAKE_CURRENT_SOURCE_DIR}/plugin_reuses_core.cmake)

set_tests_properties(${_kinetics_tests} no_engine_includes plugin_reuses_core PROPERTIES TIMEOUT 600)
