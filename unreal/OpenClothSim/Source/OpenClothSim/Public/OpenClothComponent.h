#pragma once

#include "Components/ActorComponent.h"
#include "CoreMinimal.h"

#include "OpenClothComponent.generated.h"

class UProceduralMeshComponent;
class USkinnedMeshComponent;
struct FOpenClothRunning;

/** The body regions a garment may be held at. Top is the highest part of the garment itself. */
UENUM(BlueprintType, meta = (Bitflags, UseEnumValuesAsMaskValuesInEditor = "true"))
enum class EOpenClothHold : uint8
{
	None = 0 UMETA(Hidden),
	Top = 1,
	Collar = 2,
	Shoulders = 4,
	Chest = 8,
	Waist = 16,
	Hips = 32,
	Arms = 64,
	Legs = 128,
};
ENUM_CLASS_FLAGS(EOpenClothHold)

/** Where a garment's painted freedom is kept in its vertex colors: 0 is held to the body, 1 is not painted. */
UENUM(BlueprintType)
enum class EOpenClothPainted : uint8
{
	None,
	VertexColorRed,
	VertexColorAlpha,
};

/** How the cloth meets the body's real skin, besides its solids. */
UENUM(BlueprintType)
enum class EOpenClothSkinContact : uint8
{
	/** Cloth stays off the skin as it is bent now, and under what lies over it (a belt, a cape), and what is drawn is looked at once more against both. */
	Full,
	/** The same with fewer points, for phones. */
	Light,
	/** Only the solids: the fastest, and skin can show where a joint bends out of its solid. */
	Off,
};

/** A skinned mesh component of the actor, or some of its material slots. */
USTRUCT(BlueprintType)
struct OPENCLOTHSIM_API FOpenClothMesh
{
	GENERATED_BODY()

	/** The component's name. The actor's first skinned mesh when left empty. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FName Component;

	/** The material slots of it that are meant. All of them when empty. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	TArray<FName> MaterialSlots;
};

/** A cloth's fabric. */
USTRUCT(BlueprintType)
struct OPENCLOTHSIM_API FOpenClothFabric
{
	GENERATED_BODY()

	/** 0 stretches freely, 1 does not stretch at all. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0, ClampMax = 1))
	float Stiffness = 0.85f;

	/** 0 folds freely, 1 holds its shape like card. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0, ClampMax = 1))
	float Bending = 0.2f;

	/** 0 swings on and on, 1 settles at once. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0, ClampMax = 1))
	float Damping = 0.15f;

	/** 0 slides over the body, 1 grips it. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0, ClampMax = 1))
	float Friction = 0.3f;

	/** 1 is normal gravity, 0 floats. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	float Gravity = 1;

	/** How far (metres) any of it may swing from where the bones carry it; 0 for no limit but the cloth's own. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0))
	float MaxDistance = 0;
};

USTRUCT(BlueprintType)
struct OPENCLOTHSIM_API FOpenClothGarment
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FOpenClothMesh Mesh;

	/** The body regions the garment is held at. The rest of it hangs. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (Bitmask, BitmaskEnum = "/Script/OpenClothSim.EOpenClothHold"))
	int32 Hold = 1;

	/** The share of the garment's height that Top holds. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0, ClampMax = 1))
	float Top = 0.12f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FOpenClothFabric Fabric;

	/** What this garment is worn over, besides the body. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	TArray<FOpenClothMesh> Over;

	/** Where the mesh keeps a painted freedom. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	EOpenClothPainted Painted = EOpenClothPainted::None;
};

/** A capsule of your own that moves with a bone. */
USTRUCT(BlueprintType)
struct OPENCLOTHSIM_API FOpenClothCapsule
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FName Bone;

	/** The middles of its two round ends, in the bone's own space. The same place twice is a sphere. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FVector Start = FVector::ZeroVector;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	FVector End = FVector::ZeroVector;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0))
	float Radius = 5;
};

/**
 * Makes the garments of a skinned character move as cloth. Add it to the character's actor and list the garments. Each
 * frame, after the animation, it steps the cloth and draws it with a mesh of its own; the garment's own sections are
 * hidden while it runs.
 */
UCLASS(ClassGroup = (Physics), meta = (BlueprintSpawnableComponent))
class OPENCLOTHSIM_API UOpenClothComponent : public UActorComponent
{
	GENERATED_BODY()

public:
	UOpenClothComponent();
	virtual ~UOpenClothComponent() override;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	TArray<FOpenClothGarment> Garments;

	/** What of the actor is the character's body. Every other skinned section of the actor when empty. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	TArray<FOpenClothMesh> Body;

	/** Capsules of your own, added to the body's solids. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	TArray<FOpenClothCapsule> ExtraCapsules;

	/** Unreal units in a metre. For a character of another size, its height divided by 1.8. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0.01))
	float Metre = 100;

	/** Metres per second squared. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	float Gravity = 9.81f;

	/** Keep the cloth above a flat ground. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	bool bUseGround = false;

	/** The ground's height (Z) in the world. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (EditCondition = "bUseGround"))
	double GroundZ = 0;

	/** Keep hands outside the cloth. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	bool bHands = true;

	/** How the cloth meets the body's real skin, besides its solids. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth")
	EOpenClothSkinContact SkinContact = EOpenClothSkinContact::Full;

	/** How far apart the simulated handles are, in metres. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 0.005))
	float Spacing = 0.036f;

	/** The most handles a garment has. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Open Cloth", meta = (ClampMin = 16, ClampMax = 2000))
	int32 MaxHandles = 640;

	/** Makes the cloth again, after a change to the settings or the meshes. False when no garment of it can move. */
	UFUNCTION(BlueprintCallable, Category = "Open Cloth")
	bool Rebuild();

	/** Puts the cloth back on the body, hanging and still: after a teleport or a cut to another clip. */
	UFUNCTION(BlueprintCallable, Category = "Open Cloth")
	void ResetCloth();

	/** Advances the cloth. Called each frame by itself; call it yourself only with this component's tick turned off. */
	UFUNCTION(BlueprintCallable, Category = "Open Cloth")
	void StepCloth(float DeltaSeconds);

	/** Takes the cloth out and shows the garments' own sections again. */
	UFUNCTION(BlueprintCallable, Category = "Open Cloth")
	void ClearCloth();

	/** The meshes drawn in the garments' places, in the order they were made. */
	UFUNCTION(BlueprintCallable, Category = "Open Cloth")
	TArray<UProceduralMeshComponent*> GetDrawnMeshes() const;

	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type Reason) override;
	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;

private:
	void Advance(double DeltaSeconds, bool bReset);

	UPROPERTY(Transient)
	TArray<TObjectPtr<UProceduralMeshComponent>> Drawn;

	TArray<TSharedPtr<FOpenClothRunning>> Running;

	/** The cloth is reckoned from here, not from the world's origin: its numbers are single precision. */
	FVector Origin = FVector::ZeroVector;

	bool bWantsBuild = false;
};
