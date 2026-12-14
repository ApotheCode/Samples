// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-20, M-11-21

using UnrealBuildTool;

// Editor-only automation-test module for the Kinetics plugin. It calls both
// the Blueprint adapter and the core directly (through the runtime module's exports),
// and computes its reference values independently.
public class KineticsTests : ModuleRules
{
	public KineticsTests(ReadOnlyTargetRules Target) : base(Target)
	{
		// Same floating-point mode as the runtime module, so that parity checks compare like with like.
		FPSemantics = FPSemanticsMode.Precise;
		PCHUsage = PCHUsageMode.NoPCHs;
		bUseUnity = false;

		PrivateDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "Kinetics" });
	}
}
