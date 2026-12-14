// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-17, M-11-18, M-11-19

using System.IO;
using UnrealBuildTool;

// Runtime module: a thin Blueprint adapter over the engine-agnostic kinetics core.
// The core's sources are compiled into this module (Private/KineticsCoreBridge.cpp);
// the plugin holds no copy of them.
public class Kinetics : ModuleRules
{
	public Kinetics(ReadOnlyTargetRules Target) : base(Target)
	{
		// The core's fail-closed checks (std::isfinite) and its cancellation-free evaluation
		// assume IEEE semantics. The engine's default on MSVC is /fp:fast, which permits
		// value-changing rewrites, so this module asks for /fp:precise. Overriding the
		// floating-point mode needs a private PCH, so the module uses none.
		FPSemantics = FPSemanticsMode.Precise;
		PCHUsage = PCHUsageMode.NoPCHs;
		bUseUnity = false;

		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });

		string CoreDirectory = FindCoreDirectory();
		PublicIncludePaths.Add(Path.Combine(CoreDirectory, "include"));
		PrivateIncludePaths.Add(Path.Combine(CoreDirectory, "src"));
		// The core's export hook becomes this module's export macro: dllexport here,
		// dllimport in dependent modules (the automation tests call the core directly).
		PublicDefinitions.Add("KINETICS_CORE_API=KINETICS_API");
	}

	// The core lives beside the plugin in the repository (<sample>/core). A staged,
	// self-contained copy of the plugin, made by build_plugin.py for packaging,
	// carries it under Source/KineticsCore, because the engine's BuildPlugin command
	// copies only the plugin directory.
	private string FindCoreDirectory()
	{
		string[] Candidates =
		{
			Path.Combine(PluginDirectory, "Source", "KineticsCore"),
			Path.GetFullPath(Path.Combine(PluginDirectory, "..", "..", "core")),
		};
		foreach (string Candidate in Candidates)
		{
			if (File.Exists(Path.Combine(Candidate, "include", "kinetics", "one_compartment.hpp")) &&
				File.Exists(Path.Combine(Candidate, "src", "one_compartment.cpp")))
			{
				return Candidate;
			}
		}
		throw new BuildException("Kinetics: the kinetics core was not found under {0} or {1}", Candidates[0], Candidates[1]);
	}
}
