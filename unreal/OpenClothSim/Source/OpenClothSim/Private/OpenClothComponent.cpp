#include "OpenClothComponent.h"

#include "Components/SkinnedMeshComponent.h"
#include "Core/Garment.h"
#include "Engine/SkeletalMesh.h"
#include "GameFramework/Actor.h"
#include "ProceduralMeshComponent.h"
#include "Rendering/SkeletalMeshLODRenderData.h"
#include "Rendering/SkeletalMeshRenderData.h"

DEFINE_LOG_CATEGORY_STATIC(LogOpenCloth, Log, All);

/**
 * AXES. The cloth's core has y up and is right handed; Unreal has z up and is left handed. Swapping y and z turns the one
 * into the other, so points go in and out with the two swapped, and matrices with both their rows and columns.
 */
namespace
{
constexpr int32 Swapped[4] = { 0, 2, 1, 3 };

/** Past this far from where it is reckoned from, the cloth's single precision shows. */
constexpr double FarthestFromOrigin = 200000;

/** An Unreal matrix (rows, for a row vector) as the core keeps one (columns, for a column vector). */
template <typename From, typename To>
void WriteMatrix(const From& M, To* Out)
{
	for (int32 Row = 0; Row < 4; Row++)
		for (int32 Column = 0; Column < 4; Column++) Out[Swapped[Row] * 4 + Swapped[Column]] = M.M[Row][Column];
}

/** One render section of a skinned mesh component. */
struct FPart
{
	USkinnedMeshComponent* Component = nullptr;
	int32 Section = 0;

	bool operator==(const FPart& Other) const { return Component == Other.Component && Section == Other.Section; }
};

const FSkeletalMeshLODRenderData* RenderDataOf(const USkinnedMeshComponent* Component)
{
	const USkinnedAsset* Asset = Component ? Component->GetSkinnedAsset() : nullptr;
	const FSkeletalMeshRenderData* Data = Asset ? Asset->GetResourceForRendering() : nullptr;
	const int32 Lod = Data ? Data->GetFirstValidLODIdx(0) : INDEX_NONE;
	return Lod != INDEX_NONE && Data->LODRenderData.IsValidIndex(Lod) ? &Data->LODRenderData[Lod] : nullptr;
}

/** Whether the processor can read the mesh. In a cooked game that has to be asked for in the asset. */
bool IsReadable(const USkinnedMeshComponent* Component)
{
	const FSkeletalMeshLODRenderData* Lod = RenderDataOf(Component);
	if (!Lod) return false;
	const FSkinWeightVertexBuffer* Weights = Lod->GetSkinWeightVertexBuffer();
	if (Lod->StaticVertexBuffers.PositionVertexBuffer.GetVertexData() && Lod->StaticVertexBuffers.StaticMeshVertexBuffer.GetTangentData() && Weights && Weights->GetDataVertexBuffer()->GetWeightData()) return true;
	UE_LOG(LogOpenCloth, Warning, TEXT("The mesh of %s cannot be read. Turn on Allow CPU Access for its first LOD in the skeletal mesh editor."), *Component->GetPathName());
	return false;
}

/** The sections a reference means. */
TArray<FPart> PartsOf(const AActor* Actor, const FOpenClothMesh& Mesh)
{
	TArray<FPart> To;
	TArray<USkinnedMeshComponent*> Components;
	Actor->GetComponents(Components);
	USkinnedMeshComponent* Component = nullptr;
	for (USkinnedMeshComponent* Candidate : Components)
		if (!Component && Candidate->GetSkinnedAsset() && (Mesh.Component.IsNone() || Candidate->GetFName() == Mesh.Component)) Component = Candidate;
	const FSkeletalMeshLODRenderData* Lod = RenderDataOf(Component);
	if (!Lod)
	{
		UE_LOG(LogOpenCloth, Warning, TEXT("%s has no skinned mesh component named \"%s\" with a mesh."), *Actor->GetPathName(), *Mesh.Component.ToString());
		return To;
	}
	const TArray<FName> Slots = Component->GetMaterialSlotNames();
	for (const FName& Wanted : Mesh.MaterialSlots)
		if (!Slots.Contains(Wanted)) UE_LOG(LogOpenCloth, Warning, TEXT("%s has no material slot named \"%s\"."), *Component->GetPathName(), *Wanted.ToString());
	for (int32 Section = 0; Section < Lod->RenderSections.Num(); Section++)
	{
		const int32 Slot = Lod->RenderSections[Section].MaterialIndex;
		if (Lod->RenderSections[Section].bDisabled) continue;
		if (Mesh.MaterialSlots.IsEmpty() || (Slots.IsValidIndex(Slot) && Mesh.MaterialSlots.Contains(Slots[Slot]))) To.Add({ Component, Section });
	}
	return To;
}

struct FBoneRef
{
	TWeakObjectPtr<USkinnedMeshComponent> Component;
	int32 Index = INDEX_NONE;
};

/** Every bone a cloth has to know, with where in Unreal each one is. */
struct FBones
{
	OpenCloth::BoneSet Set;
	TArray<FBoneRef> Refs;

	/** Adds a component's bones. Returns each one's number, and the matrix from the component's bind space to the set's. */
	std::vector<int> Add(USkinnedMeshComponent* Component, std::vector<double>& ToBind)
	{
		const USkeletalMesh* Mesh = Cast<USkeletalMesh>(Component->GetSkinnedAsset());
		const FReferenceSkeleton& Skeleton = Mesh->GetRefSkeleton();
		const TArray<FMatrix44f>& Inverses = Mesh->GetRefBasesInvMatrix();
		const int32 Total = FMath::Min(Skeleton.GetNum(), Inverses.Num());
		std::vector<std::string> Names(Total);
		std::vector<double> Numbers(Total * 16);
		for (int32 Bone = 0; Bone < Total; Bone++)
		{
			// Names in Unreal are alike whatever their capitals.
			Names[Bone] = TCHAR_TO_UTF8(*Skeleton.GetBoneName(Bone).ToString().ToLower());
			WriteMatrix(Inverses[Bone], &Numbers[Bone * 16]);
		}
		const std::vector<int> Map = Set.AddSkin(Names, Numbers, ToBind);
		for (int32 Bone = 0; Bone < Total; Bone++)
		{
			if (Map[Bone] < Refs.Num()) continue;
			Refs.Add({ Component, Bone });
			const int32 Parent = Skeleton.GetParentIndex(Bone);
			Set.Parents[Map[Bone]] = Parent >= 0 ? Map[Parent] : -1;
		}
		return Map;
	}

	/** Each bone's matrix in the scene, reckoned from Origin. False when a component is gone. */
	static bool Read(const TArray<FBoneRef>& From, const FVector& Origin, std::vector<float>& World)
	{
		World.resize(From.Num() * 16);
		for (int32 Bone = 0; Bone < From.Num(); Bone++)
		{
			const USkinnedMeshComponent* Component = From[Bone].Component.Get();
			if (!Component) return false;
			FMatrix M = Component->GetBoneTransform(From[Bone].Index).ToMatrixWithScale();
			M.SetOrigin(M.GetOrigin() - Origin);
			WriteMatrix(M, &World[Bone * 16]);
		}
		return true;
	}
};

/** Adds the points of a section to Skin (and its normals, when wanted), in the bind space of Bones. */
void ReadSection(FBones& Bones, const FPart& Part, OpenCloth::Skin& Skin, std::vector<float>* Normals)
{
	const FSkeletalMeshLODRenderData& Lod = *RenderDataOf(Part.Component);
	const FSkelMeshRenderSection& Section = Lod.RenderSections[Part.Section];
	const FSkinWeightVertexBuffer& Weights = *Lod.GetSkinWeightVertexBuffer();
	const int32 Influences = Weights.GetMaxBoneInfluences();
	std::vector<double> M;
	const std::vector<int> Map = Bones.Add(Part.Component, M);
	for (uint32 Vertex = Section.BaseVertexIndex; Vertex < Section.BaseVertexIndex + Section.NumVertices; Vertex++)
	{
		const FVector3f P = Lod.StaticVertexBuffers.PositionVertexBuffer.VertexPosition(Vertex);
		for (int32 Row = 0; Row < 3; Row++) Skin.Points.push_back((float)(M[Row] * P.X + M[4 + Row] * P.Z + M[8 + Row] * P.Y + M[12 + Row]));
		if (Normals)
		{
			const FVector4f N = Lod.StaticVertexBuffers.StaticMeshVertexBuffer.VertexTangentZ(Vertex);
			FVector3f Turned;
			for (int32 Row = 0; Row < 3; Row++) Turned[Row] = (float)(M[Row] * N.X + M[4 + Row] * N.Z + M[8 + Row] * N.Y);
			Turned.Normalize();
			for (int32 Row = 0; Row < 3; Row++) Normals->push_back(Turned[Row]);
		}

		/* The core takes four bones a point: the four with the largest shares. */
		int32 Best[4] = { 0, 0, 0, 0 };
		double Shares[4] = { 0, 0, 0, 0 };
		for (int32 Influence = 0; Influence < Influences; Influence++)
		{
			const double Share = Weights.GetBoneWeight(Vertex, Influence);
			const int32 Local = Weights.GetBoneIndex(Vertex, Influence);
			if (Share <= 0 || !Section.BoneMap.IsValidIndex(Local) || Section.BoneMap[Local] >= Map.size()) continue;
			int32 At = 4;
			while (At > 0 && Shares[At - 1] < Share) At--;
			if (At == 4) continue;
			for (int32 K = 3; K > At; K--)
			{
				Best[K] = Best[K - 1];
				Shares[K] = Shares[K - 1];
			}
			Best[At] = Map[Section.BoneMap[Local]];
			Shares[At] = Share;
		}
		const double Sum = Shares[0] + Shares[1] + Shares[2] + Shares[3];
		for (int32 K = 0; K < 4; K++)
		{
			Skin.Index.push_back(Best[K]);
			Skin.Weight.push_back(Sum > 0 ? (float)(Shares[K] / Sum) : K == 0 ? 1 : 0);
		}
	}
}

/** The triangles of a section, by the numbers ReadSection gives its points. */
void ReadTriangles(const FPart& Part, std::vector<int>& To, int32 First)
{
	const FSkeletalMeshLODRenderData& Lod = *RenderDataOf(Part.Component);
	const FSkelMeshRenderSection& Section = Lod.RenderSections[Part.Section];
	TArray<uint32> Indices;
	Lod.MultiSizeIndexContainer.GetIndexBuffer(Indices);
	for (uint32 Index = Section.BaseIndex; Index < Section.BaseIndex + Section.NumTriangles * 3; Index++) To.push_back(First + (int32)(Indices[Index] - Section.BaseVertexIndex));
}

/** A section of a garment as it is drawn: its triangles and UVs, and its points as they are this frame. */
struct FDrawnSection
{
	int32 First = 0;
	TArray<int32> Triangles;
	TArray<FVector2D> UVs[4];
	TArray<FColor> Colors;
	TArray<FVector> Vertices, Normals;
	TArray<FProcMeshTangent> Tangents;
	TArray<FVector> Along, Across;

	void Read(const OpenCloth::Garment& Garment)
	{
		const std::vector<float>& P = Garment.Position();
		const std::vector<float>& N = Garment.Normal();
		for (int32 I = 0; I < Vertices.Num(); I++)
		{
			const size_t K = (size_t)(First + I) * 3;
			Vertices[I] = FVector(P[K], P[K + 2], P[K + 1]);
			Normals[I] = FVector(N[K], N[K + 2], N[K + 1]);
		}

		/* Tangents, from the triangles as they lie now and their UVs: normal maps turn with the cloth. */
		for (int32 I = 0; I < Vertices.Num(); I++) Along[I] = Across[I] = FVector::ZeroVector;
		const TArray<FVector2D>& UV = UVs[0];
		for (int32 T = 0; T < Triangles.Num(); T += 3)
		{
			const int32 A = Triangles[T], B = Triangles[T + 1], C = Triangles[T + 2];
			const FVector U = Vertices[B] - Vertices[A], V = Vertices[C] - Vertices[A];
			const FVector2D S = UV[B] - UV[A], R = UV[C] - UV[A];
			const double Area = S.X * R.Y - R.X * S.Y;
			if (FMath::Abs(Area) < 1e-14) continue;
			const FVector X = (U * R.Y - V * S.Y) / Area, Y = (V * S.X - U * R.X) / Area;
			for (const int32 I : { A, B, C })
			{
				Along[I] += X;
				Across[I] += Y;
			}
		}
		for (int32 I = 0; I < Vertices.Num(); I++)
		{
			const FVector X = (Along[I] - Normals[I] * FVector::DotProduct(Along[I], Normals[I])).GetSafeNormal();
			Tangents[I] = FProcMeshTangent(X.IsZero() ? FVector::XAxisVector : X, FVector::DotProduct(FVector::CrossProduct(Normals[I], X), Across[I]) < 0);
		}
	}
};
}

/** A garment that is running. */
struct FOpenClothRunning
{
	std::unique_ptr<OpenCloth::Garment> Garment;
	TArray<FBoneRef> Bones;
	std::vector<float> World;
	TWeakObjectPtr<UProceduralMeshComponent> Mesh;
	TArray<FDrawnSection> Sections;

	/** The garment's own sections, hidden while it runs: material, section and LOD. */
	TWeakObjectPtr<USkinnedMeshComponent> Source;
	TArray<FIntVector> Hidden;
};

UOpenClothComponent::UOpenClothComponent()
{
	PrimaryComponentTick.bCanEverTick = true;
	// After the animation, and after whatever moves the character.
	PrimaryComponentTick.TickGroup = TG_PostUpdateWork;
}

UOpenClothComponent::~UOpenClothComponent() = default;

void UOpenClothComponent::BeginPlay()
{
	Super::BeginPlay();
	bWantsBuild = true;
}

void UOpenClothComponent::EndPlay(const EEndPlayReason::Type Reason)
{
	ClearCloth();
	bWantsBuild = false;
	Super::EndPlay(Reason);
}

void UOpenClothComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
	if (bWantsBuild) Rebuild();
	else if (DeltaTime > 0) StepCloth(DeltaTime);
}

void UOpenClothComponent::StepCloth(float DeltaSeconds)
{
	Advance(DeltaSeconds, false);
}

void UOpenClothComponent::ResetCloth()
{
	Advance(0, true);
}

TArray<UProceduralMeshComponent*> UOpenClothComponent::GetDrawnMeshes() const
{
	TArray<UProceduralMeshComponent*> To;
	for (UProceduralMeshComponent* Mesh : Drawn) To.Add(Mesh);
	return To;
}

void UOpenClothComponent::ClearCloth()
{
	for (const TSharedPtr<FOpenClothRunning>& Cloth : Running)
		if (USkinnedMeshComponent* Source = Cloth->Source.Get())
			for (const FIntVector& Section : Cloth->Hidden) Source->ShowMaterialSection(Section.X, Section.Y, true, Section.Z);
	Running.Empty();
	for (UProceduralMeshComponent* Mesh : Drawn)
		if (IsValid(Mesh)) Mesh->DestroyComponent();
	Drawn.Empty();
}

void UOpenClothComponent::Advance(double DeltaSeconds, bool bReset)
{
	const AActor* Owner = GetOwner();
	if (!Owner || Running.IsEmpty()) return;
	const FVector Here = Owner->GetActorLocation();
	if (bReset || FVector::Dist(Here, Origin) > FarthestFromOrigin)
	{
		Origin = Here;
		bReset = true;
	}
	const double Ground = bUseGround ? GroundZ - Origin.Z : -OpenCloth::Infinity;
	std::vector<double> Into(16);
	for (const TSharedPtr<FOpenClothRunning>& Cloth : Running)
	{
		UProceduralMeshComponent* Mesh = Cloth->Mesh.Get();
		if (!Mesh || !FBones::Read(Cloth->Bones, Origin, Cloth->World)) continue;
		if (bReset) Cloth->Garment->Reset(Cloth->World, Ground);
		else Cloth->Garment->Step(DeltaSeconds, Cloth->World, Ground);
		WriteMatrix(FTranslationMatrix(Origin) * Mesh->GetComponentTransform().ToMatrixWithScale().Inverse(), Into.data());
		Cloth->Garment->Draw(Into);
		for (int32 Index = 0; Index < Cloth->Sections.Num(); Index++)
		{
			FDrawnSection& Section = Cloth->Sections[Index];
			Section.Read(*Cloth->Garment);
			Mesh->UpdateMeshSection(Index, Section.Vertices, Section.Normals, Section.UVs[0], Section.UVs[1], Section.UVs[2], Section.UVs[3], Section.Colors, Section.Tangents);
		}
	}
}

bool UOpenClothComponent::Rebuild()
{
	using namespace OpenCloth;
	ClearCloth();
	AActor* Owner = GetOwner();
	if (!Owner) return false;

	TArray<USkinnedMeshComponent*> Components;
	Owner->GetComponents(Components);
	for (const USkinnedMeshComponent* Component : Components)
	{
		if (!Component->GetSkinnedAsset() || Component->GetNumComponentSpaceTransforms() > 0 || Component->LeaderPoseComponent.IsValid()) continue;
		// Its bones have no places yet: try again next frame.
		bWantsBuild = true;
		return false;
	}
	bWantsBuild = false;

	/* WHAT IS WHAT: the garments' sections, those they are worn over, and the body's. */
	struct FWanted
	{
		const FOpenClothGarment* Settings;
		TArray<FPart> Parts, Over;
		int32 Layer = 0;

		bool IsOver(const FWanted& Other) const { return Over.ContainsByPredicate([&Other](const FPart& Part) { return Other.Parts.Contains(Part); }); }
	};
	TArray<FWanted> Wanted;
	TArray<FPart> NotBody;
	const auto KeepReadable = [](TArray<FPart>& Parts) { Parts.RemoveAll([](const FPart& Part) { return !Cast<USkeletalMesh>(Part.Component->GetSkinnedAsset()) || !IsReadable(Part.Component); }); };
	for (const FOpenClothGarment& Garment : Garments)
	{
		FWanted Want;
		Want.Settings = &Garment;
		Want.Parts = PartsOf(Owner, Garment.Mesh);
		for (const FOpenClothMesh& Under : Garment.Over) Want.Over.Append(PartsOf(Owner, Under));
		KeepReadable(Want.Parts);
		KeepReadable(Want.Over);
		Want.Over.RemoveAll([&Want](const FPart& Part) { return Want.Parts.Contains(Part); });
		NotBody.Append(Want.Parts);
		NotBody.Append(Want.Over);
		if (!Want.Parts.IsEmpty()) Wanted.Add(MoveTemp(Want));
	}
	if (Wanted.IsEmpty()) return false;
	TArray<FPart> BodyParts;
	for (const FOpenClothMesh& Mesh : Body) BodyParts.Append(PartsOf(Owner, Mesh));
	if (Body.IsEmpty())
	{
		for (USkinnedMeshComponent* Component : Components)
		{
			if (!Component->GetSkinnedAsset()) continue;
			FOpenClothMesh Whole;
			Whole.Component = Component->GetFName();
			for (const FPart& Part : PartsOf(Owner, Whole))
				if (!NotBody.Contains(Part)) BodyParts.Add(Part);
		}
	}
	KeepReadable(BodyParts);
	Origin = Owner->GetActorLocation();

	/* THE BODY'S SOLIDS, in their own bones' space: the same whatever space a garment was bound in. */
	struct FNamedSolid
	{
		std::string Bone;
		OpenCloth::Solid Solid;
		bool bIsSkin;
	};
	std::vector<FNamedSolid> Solids;
	if (!BodyParts.IsEmpty())
	{
		FBones Bones;
		Skin BodySkin;
		for (const FPart& Part : BodyParts) ReadSection(Bones, Part, BodySkin, nullptr);
		std::vector<float> World;
		FBones::Read(Bones.Refs, Origin, World);
		if (BodySkin.Count() > 0)
			for (const BoneSolid& Entry : OpenCloth::Body::Solids(Bones.Set, BodySkin, Metre / Garment::UnitOf(Bones.Set, BodySkin, World), Hold::UpOf(Bones.Set, World)))
				Solids.push_back({ Bones.Set.Names[Entry.Bone], Entry.Solid, Entry.Skin });
	}
	for (const FOpenClothCapsule& Capsule : ExtraCapsules)
		Solids.push_back({ TCHAR_TO_UTF8(*Capsule.Bone.ToString().ToLower()), Solid::FromCapsule(Capsule.Start.X, Capsule.Start.Z, Capsule.Start.Y, Capsule.End.X, Capsule.End.Z, Capsule.End.Y, Capsule.Radius), false });

	/* THE GARMENTS, those worn underneath first: one over another meets the lower one where it was just drawn. */
	for (int32 Pass = 0; Pass < Wanted.Num(); Pass++)
		for (FWanted& Want : Wanted)
			for (const FWanted& Other : Wanted)
				if (&Want != &Other && Want.IsOver(Other)) Want.Layer = FMath::Min(FMath::Max(Want.Layer, Other.Layer + 1), Wanted.Num());
	Wanted.StableSort([](const FWanted& A, const FWanted& B) { return A.Layer < B.Layer; });
	TArray<TPair<FPart, std::vector<uint8_t>>> HeldOf;
	struct FMade
	{
		TArray<FPart> Parts;
		std::shared_ptr<const DrawnCloth> Drawn;
	};
	TArray<FMade> Made;
	const bool bIsMet = SkinContact != EOpenClothSkinContact::Off;
	for (const FWanted& Want : Wanted)
	{
		const FOpenClothGarment& Settings = *Want.Settings;
		USkinnedMeshComponent* Source = Want.Parts[0].Component;
		const FSkeletalMeshLODRenderData& Lod = *RenderDataOf(Source);
		TSharedPtr<FOpenClothRunning> Cloth = MakeShared<FOpenClothRunning>();
		FBones Bones;
		GarmentInput Input;
		TArray<uint32> Indices;
		Lod.MultiSizeIndexContainer.GetIndexBuffer(Indices);
		const FStaticMeshVertexBuffer& Buffer = Lod.StaticVertexBuffers.StaticMeshVertexBuffer;
		const FColorVertexBuffer& Colors = Lod.StaticVertexBuffers.ColorVertexBuffer;
		const bool bHasColors = Colors.GetNumVertices() == Lod.GetNumVertices() && Colors.GetVertexData();
		for (const FPart& Part : Want.Parts)
		{
			const FSkelMeshRenderSection& From = Lod.RenderSections[Part.Section];
			FDrawnSection& To = Cloth->Sections.AddDefaulted_GetRef();
			To.First = Input.Skin.Count();
			ReadSection(Bones, Part, Input.Skin, &Input.Normals);
			ReadTriangles(Part, Input.Triangles, To.First);
			To.Vertices.SetNumZeroed(From.NumVertices);
			To.Normals.SetNumZeroed(From.NumVertices);
			To.Along.SetNumZeroed(From.NumVertices);
			To.Across.SetNumZeroed(From.NumVertices);
			To.Tangents.SetNum(From.NumVertices);
			for (uint32 Index = From.BaseIndex; Index < From.BaseIndex + From.NumTriangles * 3; Index++) To.Triangles.Add(Indices[Index] - From.BaseVertexIndex);
			for (uint32 Channel = 0; Channel < FMath::Clamp(Buffer.GetNumTexCoords(), 1u, 4u); Channel++)
				for (uint32 Vertex = 0; Vertex < From.NumVertices; Vertex++)
					To.UVs[Channel].Add(Channel < Buffer.GetNumTexCoords() ? FVector2D(Buffer.GetVertexUV(From.BaseVertexIndex + Vertex, Channel)) : FVector2D::ZeroVector);
			if (!bHasColors) continue;
			for (uint32 Vertex = 0; Vertex < From.NumVertices; Vertex++)
			{
				const FColor Color = Colors.VertexColor(From.BaseVertexIndex + Vertex);
				To.Colors.Add(Color);
				if (Settings.Painted != EOpenClothPainted::None) Input.Freedom.push_back((Settings.Painted == EOpenClothPainted::VertexColorRed ? Color.R : Color.A) / 255.0f);
			}
		}

		// The body's bones too: a skirt is often skinned to the hips alone, and the legs still push it.
		std::vector<double> Ignored;
		for (const FPart& Part : BodyParts) Bones.Add(Part.Component, Ignored);
		std::vector<Worn> WornUnder;
		for (const FPart& Part : Want.Over)
		{
			Worn& Under = WornUnder.emplace_back();
			ReadSection(Bones, Part, Under.Skin, nullptr);
			for (const TPair<FPart, std::vector<uint8_t>>& Held : HeldOf)
				if (Held.Key == Part) Under.Use = Held.Value;
		}
		if (bIsMet)
		{
			const auto Met = std::make_shared<Contact>();
			Met->Light = SkinContact == EOpenClothSkinContact::Light;
			const auto Add = [&Bones](std::vector<WornMesh>& To, const TArray<FPart>& Parts, const TArray<FPart>& Used, const std::shared_ptr<const DrawnCloth>& At)
			{
				WornMesh& Mesh = To.emplace_back();
				Mesh.Drawn = At;
				for (const FPart& Part : Parts)
				{
					const int32 First = Mesh.Skin.Count();
					ReadSection(Bones, Part, Mesh.Skin, &Mesh.Normals);
					if (Used.Contains(Part)) ReadTriangles(Part, Mesh.Triangles, First);
				}
			};
			for (const FPart& Part : BodyParts) Add(Met->Body, { Part }, BodyParts, nullptr);
			// A garment that is cloth is met as a whole, where it was drawn. What of it this one is not worn over is left out.
			TArray<FPart> Still = Want.Over;
			for (const FMade& Lower : Made)
			{
				if (Still.RemoveAll([&Lower](const FPart& Part) { return Lower.Parts.Contains(Part); }) > 0) Add(Met->Beneath, Lower.Parts, Want.Over, Lower.Drawn);
			}
			for (const FPart& Part : Still) Add(Met->Beneath, { Part }, Still, nullptr);
			Input.Contact = Met;
		}
		FBones::Read(Bones.Refs, Origin, Input.World);
		Input.Held = Hold::ByRegion(Bones.Set, Input.Skin, Settings.Hold, Settings.Top, Hold::UpOf(Bones.Set, Input.World));
		std::vector<BoneSolid> Known;
		for (const FNamedSolid& Entry : Solids)
		{
			const int Bone = Bones.Set.IndexOf(Entry.Bone);
			if (Bone >= 0) Known.push_back({ Bone, Entry.Solid, Entry.bIsSkin });
		}
		Input.Solids = OpenCloth::Body::SolidsOver(Bones.Set, Known, WornUnder);
		Input.Bones = Bones.Set;
		Input.Fabric = { Settings.Fabric.Stiffness, Settings.Fabric.Bending, Settings.Fabric.Damping, Settings.Fabric.Friction, Settings.Fabric.Gravity, Settings.Fabric.MaxDistance };
		Input.Metre = Metre;
		Input.G = Gravity;
		Input.Spacing = Spacing;
		Input.Most = MaxHandles;
		Input.Hands = bHands;
		Cloth->Garment = Garment::Create(std::move(Input));
		if (!Cloth->Garment) continue;
		Cloth->Bones = Bones.Refs;
		Made.Add({ Want.Parts, Cloth->Garment->Drawn });
		const std::vector<uint8_t> HeldPoints = Cloth->Garment->HeldPoints();
		for (int32 Index = 0; Index < Want.Parts.Num(); Index++)
		{
			const FDrawnSection& Section = Cloth->Sections[Index];
			HeldOf.Emplace(Want.Parts[Index], std::vector<uint8_t>(HeldPoints.begin() + Section.First, HeldPoints.begin() + Section.First + Section.Vertices.Num()));
		}

		/* THE MESH THAT IS DRAWN, in the garment's place. */
		UProceduralMeshComponent* Mesh = NewObject<UProceduralMeshComponent>(Owner, NAME_None, RF_Transient);
		Mesh->SetupAttachment(Source);
		Mesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		Mesh->SetCastShadow(Source->CastShadow);
		Mesh->SetReceivesDecals(Source->bReceivesDecals);
		Mesh->SetOwnerNoSee(Source->bOwnerNoSee);
		Mesh->SetOnlyOwnerSee(Source->bOnlyOwnerSee);
		Mesh->LightingChannels = Source->LightingChannels;
		Mesh->RegisterComponent();
		Cloth->Mesh = Mesh;
		Cloth->Source = Source;
		Drawn.Add(Mesh);
		for (int32 Index = 0; Index < Want.Parts.Num(); Index++)
		{
			const int32 Material = Lod.RenderSections[Want.Parts[Index].Section].MaterialIndex;
			const FDrawnSection& Section = Cloth->Sections[Index];
			Mesh->CreateMeshSection(Index, Section.Vertices, Section.Triangles, Section.Normals, Section.UVs[0], Section.UVs[1], Section.UVs[2], Section.UVs[3], Section.Colors, Section.Tangents, false);
			Mesh->SetMaterial(Index, Source->GetMaterial(Material));
			// Every LOD of the garment's own sections is hidden: the cloth is drawn at them all.
			const TIndirectArray<FSkeletalMeshLODRenderData>& Lods = Source->GetSkinnedAsset()->GetResourceForRendering()->LODRenderData;
			for (int32 LodIndex = 0; LodIndex < Lods.Num(); LodIndex++)
			{
				if (!Source->IsMaterialSectionShown(Material, LodIndex)) continue;
				for (int32 At = 0; At < Lods[LodIndex].RenderSections.Num(); At++)
				{
					if (Lods[LodIndex].RenderSections[At].MaterialIndex != Material) continue;
					Source->ShowMaterialSection(Material, At, false, LodIndex);
					Cloth->Hidden.Add(FIntVector(Material, At, LodIndex));
				}
			}
		}
		for (USkinnedMeshComponent* Component : Components) AddTickPrerequisiteComponent(Component);
		Running.Add(MoveTemp(Cloth));
	}
	ResetCloth();
	return !Running.IsEmpty();
}
