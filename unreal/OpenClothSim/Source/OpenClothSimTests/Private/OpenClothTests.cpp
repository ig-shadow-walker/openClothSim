#include "Animation/Skeleton.h"
#include "Components/PoseableMeshComponent.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/SkinnedAssetCommon.h"
#include "Engine/World.h"
#include "GameFramework/WorldSettings.h"
#include "MeshDescription.h"
#include "Misc/AutomationTest.h"
#include "Modules/ModuleManager.h"
#include "OpenClothComponent.h"
#include "ProceduralMeshComponent.h"
#include "ReferenceSkeleton.h"
#include "SkeletalMeshAttributes.h"
#include "StaticToSkeletalMeshConverter.h"

IMPLEMENT_MODULE(FDefaultModuleImpl, OpenClothSimTests)

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
/** A small person made of tubes, in a skirt carried by the hips alone. Centimetres, z up, facing +y. */
struct FPerson
{
	static constexpr int32 Around = 24;
	static constexpr float BeltRadius = 20;

	UWorld* World = nullptr;
	AActor* Actor = nullptr;
	UPoseableMeshComponent* Mesh = nullptr;
	UOpenClothComponent* Cloth = nullptr;
	FMeshDescription Description;

	void Tube(const FName Slot, FVector2f Axis, float Top, float Bottom, float TopRadius, float BottomRadius, int32 Rings, int32 Bone)
	{
		FSkeletalMeshAttributes Attributes(Description);
		const FPolygonGroupID Group = [&]
		{
			for (const FPolygonGroupID Known : Description.PolygonGroups().GetElementIDs())
				if (Attributes.GetPolygonGroupMaterialSlotNames()[Known] == Slot) return Known;
			const FPolygonGroupID New = Description.CreatePolygonGroup();
			Attributes.GetPolygonGroupMaterialSlotNames()[New] = Slot;
			return New;
		}();
		TArray<FVertexInstanceID> Made;
		for (int32 Ring = 0; Ring < Rings; Ring++)
		{
			for (int32 Side = 0; Side < Around; Side++)
			{
				const float Down = Ring / (Rings - 1.0f), Angle = Side * UE_TWO_PI / Around, Radius = FMath::Lerp(TopRadius, BottomRadius, Down);
				const FVertexID Vertex = Description.CreateVertex();
				const FVector3f Out(FMath::Cos(Angle), FMath::Sin(Angle), 0);
				Attributes.GetVertexPositions()[Vertex] = FVector3f(Axis.X, Axis.Y, FMath::Lerp(Top, Bottom, Down)) + Out * Radius;
				Attributes.GetVertexSkinWeights().Set(Vertex, { UE::AnimationCore::FBoneWeight(Bone, 1.0f) });
				const FVertexInstanceID Instance = Description.CreateVertexInstance(Vertex);
				Attributes.GetVertexInstanceNormals()[Instance] = (Out + FVector3f::UpVector * (BottomRadius - TopRadius) / (Top - Bottom)).GetSafeNormal();
				Attributes.GetVertexInstanceUVs().Set(Instance, 0, FVector2f(Side / (float)Around, Down));
				Made.Add(Instance);
			}
		}
		for (int32 Ring = 1; Ring < Rings; Ring++)
		{
			for (int32 Side = 0; Side < Around; Side++)
			{
				const int32 A = (Ring - 1) * Around + Side, B = (Ring - 1) * Around + (Side + 1) % Around, C = A + Around, D = B + Around;
				Description.CreateTriangle(Group, { Made[A], Made[B], Made[C] });
				Description.CreateTriangle(Group, { Made[C], Made[B], Made[D] });
			}
		}
	}

	/** Belt: whether it wears one, a ring of 20 cm across its waist, a little outside the skirt. Coat: and a coat over the skirt. */
	explicit FPerson(const FTransform& Place = FTransform::Identity, bool bBelt = false, bool bCoat = false)
	{
		World = UWorld::CreateWorld(EWorldType::Game, false);
		FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Game);
		Context.SetCurrentWorld(World);

		FReferenceSkeleton Skeleton;
		{
			FReferenceSkeletonModifier Modifier(Skeleton, nullptr);
			const auto Bone = [&](const TCHAR* Name, int32 Parent, FVector At) { Modifier.Add(FMeshBoneInfo(Name, Name, Parent), FTransform(At)); };
			Bone(TEXT("pelvis"), INDEX_NONE, FVector(0, 0, 100));
			Bone(TEXT("spine_01"), 0, FVector(0, 0, 15));
			Bone(TEXT("thigh_l"), 0, FVector(-9, 0, -5));
			Bone(TEXT("calf_l"), 2, FVector(0, 0, -43));
			Bone(TEXT("thigh_r"), 0, FVector(9, 0, -5));
			Bone(TEXT("calf_r"), 4, FVector(0, 0, -43));
		}
		FSkeletalMeshAttributes(Description).Register();
		Tube(TEXT("Body"), FVector2f(0, 0), 112, 93, 14, 15, 6, 0);
		Tube(TEXT("Body"), FVector2f(0, 0), 145, 112, 15, 13, 8, 1);
		Tube(TEXT("Body"), FVector2f(-9, 0), 95, 52, 8, 5.5f, 12, 2);
		Tube(TEXT("Body"), FVector2f(-9, 0), 52, 8, 5.5f, 4, 12, 3);
		Tube(TEXT("Body"), FVector2f(9, 0), 95, 52, 8, 5.5f, 12, 4);
		Tube(TEXT("Body"), FVector2f(9, 0), 52, 8, 5.5f, 4, 12, 5);
		Tube(TEXT("Skirt"), FVector2f(0, 0), 110, 45, 16.5f, 30, 26, 0);
		if (bBelt) Tube(TEXT("Belt"), FVector2f(0, 0), 103, 97, BeltRadius, BeltRadius, 5, 0);
		if (bCoat) Tube(TEXT("Coat"), FVector2f(0, 0), 112, 50, 18, 31, 26, 0);

		USkeletalMesh* Asset = NewObject<USkeletalMesh>();
		TArray<FSkeletalMaterial> Materials;
		for (const TCHAR* Slot : { TEXT("Body"), TEXT("Skirt") }) Materials.Add(FSkeletalMaterial(nullptr, FName(Slot), FName(Slot)));
		if (bBelt) Materials.Add(FSkeletalMaterial(nullptr, FName(TEXT("Belt")), FName(TEXT("Belt"))));
		if (bCoat) Materials.Add(FSkeletalMaterial(nullptr, FName(TEXT("Coat")), FName(TEXT("Coat"))));
		FStaticToSkeletalMeshConverter::FInitializationParams Params;
		Params.Materials = Materials;
		const FMeshDescription* Descriptions[] = { &Description };
		verify(FStaticToSkeletalMeshConverter::InitializeSkeletalMeshFromMeshDescriptions(Asset, Descriptions, Skeleton, Params));

		USkeleton* Bones = NewObject<USkeleton>();
		Bones->MergeAllBonesToBoneTree(Asset);
		Asset->SetSkeleton(Bones);

		Actor = World->SpawnActor<AActor>();
		Mesh = NewObject<UPoseableMeshComponent>(Actor, TEXT("Mesh"));
		Actor->SetRootComponent(Mesh);
		Mesh->SetSkinnedAssetAndUpdate(Asset);
		Mesh->RegisterComponent();
		Actor->SetActorTransform(Place);
		Cloth = NewObject<UOpenClothComponent>(Actor, TEXT("Cloth"));
		Cloth->Garments.AddDefaulted();
		Cloth->Garments[0].Mesh.MaterialSlots = { TEXT("Skirt") };
		Cloth->RegisterComponent();
	}

	~FPerson()
	{
		Cloth->ClearCloth();
		GEngine->DestroyWorldContext(World);
		World->DestroyWorld(false);
	}

	TArray<FVector> Points() const
	{
		TArray<FVector> To;
		for (UProceduralMeshComponent* Drawn : Cloth->GetDrawnMeshes())
			for (const FProcMeshVertex& Vertex : Drawn->GetProcMeshSection(0)->ProcVertexBuffer) To.Add(Vertex.Position);
		return To;
	}

	/** How far the furthest drawn point is outside a garment worn over it, by the plane at that one's nearest point. Below its hem (its last ring) nothing covers it. */
	static double Outside(UProceduralMeshComponent* Inner, UProceduralMeshComponent* Outer)
	{
		double Worst = 0;
		for (const FProcMeshVertex& Vertex : Inner->GetProcMeshSection(0)->ProcVertexBuffer)
		{
			const FProcMeshVertex* Nearest = nullptr;
			for (const FProcMeshVertex& Other : Outer->GetProcMeshSection(0)->ProcVertexBuffer)
				if (!Nearest || FVector::DistSquared(Other.Position, Vertex.Position) < FVector::DistSquared(Nearest->Position, Vertex.Position)) Nearest = &Other;
			if (Nearest && Nearest->UV0.Y < 0.99 && FVector::Dist(Nearest->Position, Vertex.Position) < 5) Worst = FMath::Max(Worst, FVector::DotProduct(Vertex.Position - Nearest->Position, Nearest->Normal));
		}
		return Worst;
	}

	/** How deep the deepest drawn point is inside a leg's tube, in centimetres. */
	double Deepest() const
	{
		struct FLeg { const TCHAR* Bone; double Length, Top, Bottom; };
		double Worst = 0;
		for (const FLeg& Leg : { FLeg{ TEXT("thigh_l"), 43, 8, 5.5 }, FLeg{ TEXT("thigh_r"), 43, 8, 5.5 }, FLeg{ TEXT("calf_l"), 44, 5.5, 4 }, FLeg{ TEXT("calf_r"), 44, 5.5, 4 } })
		{
			const FTransform Bone = Mesh->GetBoneTransformByName(Leg.Bone, EBoneSpaces::ComponentSpace);
			for (const FVector& Point : Points())
			{
				const FVector Q = Bone.InverseTransformPosition(Point);
				if (Q.Z <= 0 && Q.Z >= -Leg.Length) Worst = FMath::Max(Worst, FMath::Lerp(Leg.Top, Leg.Bottom, -Q.Z / Leg.Length) - FVector2D(Q.X, Q.Y).Size());
			}
		}
		return Worst;
	}

	void Bend(const TCHAR* Bone, double Degrees)
	{
		// About x: a positive angle lifts the front (+y).
		const FTransform Rest = Mesh->GetBoneTransformByName(Bone, EBoneSpaces::ComponentSpace);
		Mesh->SetBoneTransformByName(Bone, FTransform(FQuat(FVector::XAxisVector, FMath::DegreesToRadians(Degrees)), Rest.GetLocation()), EBoneSpaces::ComponentSpace);
		Mesh->RefreshBoneTransforms();
	}
};
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothHangs, "OpenClothSim.HangsStillAtRest", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothHangs::RunTest(const FString&)
{
	FPerson Person;
	if (!TestTrue(TEXT("The skirt runs"), Person.Cloth->Rebuild())) return false;
	TestFalse(TEXT("The garment's own section is hidden"), Person.Mesh->IsMaterialSectionShown(1, 0));
	TestTrue(TEXT("The body is still shown"), Person.Mesh->IsMaterialSectionShown(0, 0));
	const TArray<FVector> Start = Person.Points();
	for (int32 Frame = 0; Frame < 120; Frame++) Person.Cloth->StepCloth(1 / 60.0f);
	const TArray<FVector> Before = Person.Points();
	Person.Cloth->StepCloth(1 / 60.0f);
	const TArray<FVector> After = Person.Points();
	double Moved = 0, Off = 0, Low = 1e9, High = -1e9, Outward = 0;
	for (int32 I = 0; I < After.Num(); I++)
	{
		Moved = FMath::Max(Moved, FVector::Dist(After[I], Before[I]));
		Off = FMath::Max(Off, FVector::Dist(After[I], Start[I]));
		Low = FMath::Min(Low, After[I].Z);
		High = FMath::Max(High, After[I].Z);
		const FVector Normal = Person.Cloth->GetDrawnMeshes()[0]->GetProcMeshSection(0)->ProcVertexBuffer[I].Normal;
		Outward += FVector::DotProduct(Normal, FVector(After[I].X, After[I].Y, 0).GetSafeNormal()) / After.Num();
	}
	AddInfo(FString::Printf(TEXT("%d points, moved %.4f, off %.2f, from z %.1f to %.1f, normals %.3f, deepest %.3f"), After.Num(), Moved, Off, Low, High, Outward, Person.Deepest()));
	TestTrue(TEXT("Every point is drawn"), After.Num() >= 26 * FPerson::Around);
	TestTrue(TEXT("It comes to rest"), Moved < 0.2);
	TestTrue(TEXT("It hangs where it was"), Off < 6 && Low > 38 && FMath::Abs(High - 110) < 0.5);
	TestTrue(TEXT("Normals face out"), Outward > 0.85);
	TestTrue(TEXT("The legs do not go through"), Person.Deepest() < 0.5);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothKnee, "OpenClothSim.ALiftedKneeCarriesTheSkirt", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothKnee::RunTest(const FString&)
{
	// Far off, turned and scaled: the cloth is the same as at the world's middle.
	FPerson Person(FTransform(FRotator(0, 130, 0), FVector(900000, -400000, 5000), FVector(2)));
	Person.Cloth->Metre = 200;
	if (!TestTrue(TEXT("The skirt runs"), Person.Cloth->Rebuild())) return false;
	double Worst = 0, Front = 0;
	for (int32 Frame = 0; Frame < 120; Frame++)
	{
		const double Lift = FMath::Sin(FMath::Min(1.0, Frame / 40.0) * UE_HALF_PI) * 75;
		Person.Bend(TEXT("thigh_l"), Lift);
		Person.Cloth->StepCloth(1 / 60.0f);
		Worst = FMath::Max(Worst, Person.Deepest());
	}
	for (const FVector& Point : Person.Points()) Front = FMath::Max(Front, Point.Y);
	AddInfo(FString::Printf(TEXT("deepest %.2f, front %.1f"), Worst, Front));
	TestTrue(TEXT("The leg does not go through"), Worst < 3);
	TestTrue(TEXT("The skirt is lifted by the knee"), Front > 42);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothBelt, "OpenClothSim.StaysUnderABelt", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothBelt::RunTest(const FString&)
{
	for (const EOpenClothSkinContact Contact : { EOpenClothSkinContact::Full, EOpenClothSkinContact::Light, EOpenClothSkinContact::Off })
	{
		FPerson Person(FTransform::Identity, true);
		Person.Cloth->SkinContact = Contact;
		if (!TestTrue(TEXT("The skirt runs"), Person.Cloth->Rebuild())) return false;
		double Through = 0;
		for (int32 Frame = 0; Frame < 120; Frame++)
		{
			const double Sway = FMath::Sin(Frame * 0.2) * 15;
			Person.Actor->SetActorLocation(FVector(Sway, 0, 0));
			Person.Bend(TEXT("thigh_l"), FMath::Sin(FMath::Min(1.0, Frame / 40.0) * UE_HALF_PI) * 50);
			Person.Cloth->StepCloth(1 / 60.0f);
			for (const FVector& Point : Person.Points())
				if (FMath::Abs(Point.Z - 100) < 3) Through = FMath::Max(Through, FVector2D(Point.X, Point.Y).Size() - FPerson::BeltRadius);
		}
		AddInfo(FString::Printf(TEXT("contact %d: %.2f cm through the belt"), (int32)Contact, Through));
		if (Contact == EOpenClothSkinContact::Off) TestTrue(TEXT("Without it, the skirt swings through the belt"), Through > 1.5);
		else TestTrue(TEXT("The skirt stays under the belt"), Through < 0.2);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothLayers, "OpenClothSim.AGarmentOverAnotherStaysOutsideIt", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothLayers::RunTest(const FString&)
{
	FPerson Person(FTransform::Identity, false, true);
	// Listed first, and still made after what it is worn over.
	FOpenClothGarment Coat;
	Coat.Mesh.MaterialSlots = { TEXT("Coat") };
	Coat.Over.AddDefaulted_GetRef().MaterialSlots = { TEXT("Skirt") };
	Person.Cloth->Garments.Insert(Coat, 0);
	if (!TestTrue(TEXT("They run"), Person.Cloth->Rebuild())) return false;
	const TArray<UProceduralMeshComponent*> Drawn = Person.Cloth->GetDrawnMeshes();
	if (!TestEqual(TEXT("Both are cloth"), Drawn.Num(), 2)) return false;
	double Worst = 0;
	for (int32 Frame = 0; Frame < 120; Frame++)
	{
		Person.Bend(TEXT("thigh_l"), FMath::Sin(FMath::Min(1.0, Frame / 40.0) * UE_HALF_PI) * 60);
		Person.Cloth->StepCloth(1 / 60.0f);
		if (Frame % 4 == 0) Worst = FMath::Max(Worst, FPerson::Outside(Drawn[0], Drawn[1]));
	}
	AddInfo(FString::Printf(TEXT("%.2f cm of the skirt outside the coat"), Worst));
	TestTrue(TEXT("The skirt stays inside the coat"), Worst < 0.3);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothOff, "OpenClothSim.ClearingPutsTheGarmentBack", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothOff::RunTest(const FString&)
{
	FPerson Person;
	TestTrue(TEXT("The skirt runs"), Person.Cloth->Rebuild());
	Person.Cloth->ClearCloth();
	TestTrue(TEXT("The garment is shown again"), Person.Mesh->IsMaterialSectionShown(1, 0));
	TestEqual(TEXT("Nothing is drawn"), Person.Cloth->GetDrawnMeshes().Num(), 0);
	Person.Cloth->Garments[0].Hold = (int32)EOpenClothHold::Hips;
	TestFalse(TEXT("Held all over, it stays a skinned mesh"), Person.Cloth->Rebuild());
	TestTrue(TEXT("And is shown"), Person.Mesh->IsMaterialSectionShown(1, 0));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpenClothPlays, "OpenClothSim.RunsByItselfInPlay", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpenClothPlays::RunTest(const FString&)
{
	FPerson Person;
	Person.World->InitializeActorsForPlay(FURL());
	Person.World->BeginPlay();
	// A world with no game mode does not tell its actors that play began.
	Person.World->GetWorldSettings()->NotifyBeginPlay();
	for (int32 Frame = 0; Frame < 30; Frame++)
	{
		Person.World->Tick(LEVELTICK_All, 1 / 60.0f);
		GFrameCounter++;
	}
	if (!TestEqual(TEXT("The skirt is made by itself"), Person.Cloth->GetDrawnMeshes().Num(), 1)) return false;
	const TArray<FVector> Before = Person.Points();
	// The character is turned: the free cloth trails behind.
	Person.Actor->SetActorRotation(FRotator(0, 40, 0));
	Person.World->Tick(LEVELTICK_All, 1 / 60.0f);
	const TArray<FVector> After = Person.Points();
	double Most = 0;
	for (int32 I = 0; I < After.Num(); I++) Most = FMath::Max(Most, FVector::Dist(After[I], Before[I]));
	AddInfo(FString::Printf(TEXT("trails by %.1f"), Most));
	TestTrue(TEXT("The cloth steps each frame"), Most > 2);
	return true;
}

#endif
