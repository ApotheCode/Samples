// @provenance new

// Compiles the engine-agnostic kinetics core into this module. The core's source
// file is included from its own location (the Build.cs adds core/src to the private
// include path), so the plugin and the standalone CMake build compile the same
// file, and the plugin contains no second copy of the mathematics. Unity builds are
// off for this module, so this translation unit holds the core alone.
//
// HAL/Platform.h comes first: the Build.cs defines the core's export hook as this
// module's export macro, which expands to the engine's DLLEXPORT.

#include "HAL/Platform.h"
#include "kinetics/one_compartment.hpp"
#include "one_compartment.cpp"
