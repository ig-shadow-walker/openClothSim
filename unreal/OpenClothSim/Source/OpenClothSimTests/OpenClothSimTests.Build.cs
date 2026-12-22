using UnrealBuildTool;

public class OpenClothSimTests : ModuleRules
{
	public OpenClothSimTests(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PrivateDependencyModuleNames.AddRange(new[]
		{
			"Core", "CoreUObject", "Engine", "OpenClothSim", "ProceduralMeshComponent",
			"MeshDescription", "SkeletalMeshDescription", "StaticMeshDescription", "SkeletalMeshUtilitiesCommon",
		});
	}
}
