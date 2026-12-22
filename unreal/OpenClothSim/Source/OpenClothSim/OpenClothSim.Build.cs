using UnrealBuildTool;

public class OpenClothSim : ModuleRules
{
	public OpenClothSim(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "ProceduralMeshComponent" });
		PrivateDependencyModuleNames.AddRange(new[] { "RenderCore", "RHI" });
	}
}
