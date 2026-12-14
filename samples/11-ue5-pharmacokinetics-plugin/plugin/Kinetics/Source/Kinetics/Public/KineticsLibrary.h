// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-22, M-11-23, M-11-24, M-11-25, M-11-31

#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "kinetics/one_compartment.hpp"
#include "KineticsLibrary.generated.h"

// Blueprint adapter over the engine-agnostic one-compartment kinetics core
// (kinetics/one_compartment.hpp). Every function converts its arguments, calls the
// core once and converts the result back; the model mathematics live only in the
// core. Units: seconds, litres, milligrams, mg/L, rate constants in 1/s.
//
// Illustrative numerical sample; not clinical or dosing advice.

/** Outcome of a kinetics call; mirrors kinetics::Status one to one. Every value but Ok comes with a result of 0. */
UENUM(BlueprintType)
enum class EKineticsStatus : uint8
{
	Ok,
	InvalidVolume,
	InvalidEliminationRate,
	InvalidAbsorptionRate,
	InvalidDose,
	InvalidTime,
	/** No finite value exists (no elimination with absorption: no finite peak; no elimination with a positive dose: no finite AUC). */
	Unbounded,
	/** Valid inputs whose result overflows. */
	NonFiniteResult
};

/** One-compartment parameters. */
USTRUCT(BlueprintType)
struct KINETICS_API FKineticsOneCompartment
{
	GENERATED_BODY()

	/** Volume of distribution (L). Must be finite and > 0. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Numerical Kinetics")
	double VolumeOfDistribution_L = 1.0;

	/** First-order elimination rate constant k (1/s). Must be finite and >= 0. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Numerical Kinetics")
	double EliminationRate_PerSecond = 0.0;

	/**
	 * First-order absorption rate constant ka (1/s). 0 selects the IV bolus (instantaneous
	 * C0 = Dose / V); > 0 selects first-order absorption (the Bateman function), which starts
	 * at 0 and peaks at t = ln(ka / k) / (ka - k). Must be finite and >= 0.
	 * 0 is a route selector, not "no absorption": a vanishing positive ka gives a vanishing
	 * concentration, ka = 0 the full IV curve. A dose that is not absorbed is a dose of 0.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Numerical Kinetics")
	double AbsorptionRate_PerSecond = 0.0;
};

/** One administered dose, for superposition. */
USTRUCT(BlueprintType)
struct KINETICS_API FKineticsDose
{
	GENERATED_BODY()

	/** Bioavailable amount (mg). Must be finite and >= 0. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Numerical Kinetics")
	double Amount_mg = 0.0;

	/** Administration time (s). Must be finite. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Numerical Kinetics")
	double TimeSeconds = 0.0;
};

UCLASS()
class KINETICS_API UKineticsLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	/** Concentration (mg/L) of one dose given at time 0, at ElapsedSeconds. Negative elapsed time: 0 (not given yet). */
	UFUNCTION(BlueprintPure, Category = "Numerical Kinetics")
	static double Concentration(const FKineticsOneCompartment& Model, double Dose_mg, double ElapsedSeconds, EKineticsStatus& Status);

	/** Superposition (mg/L) of the doses given at or before TimeSeconds. Every dose is validated, including future ones. */
	UFUNCTION(BlueprintPure, Category = "Numerical Kinetics")
	static double ConcentrationFromDoses(const FKineticsOneCompartment& Model, const TArray<FKineticsDose>& Doses, double TimeSeconds,
		EKineticsStatus& Status);

	/** Time (s) and value (mg/L) of the single-dose peak. IV bolus: time 0. No elimination with absorption: Unbounded. */
	UFUNCTION(BlueprintPure, Category = "Numerical Kinetics")
	static EKineticsStatus PeakOfSingleDose(const FKineticsOneCompartment& Model, double Dose_mg, double& PeakTimeSeconds,
		double& PeakConcentration_mgPerL);

	/** Area under the single-dose curve from 0 to infinity (mg s / L), Dose / (V k). Dose 0: 0 and Ok, for any k. No elimination with a positive dose: Unbounded. */
	UFUNCTION(BlueprintPure, Category = "Numerical Kinetics")
	static double AreaUnderCurveToInfinity(const FKineticsOneCompartment& Model, double Dose_mg, EKineticsStatus& Status);

	/** Conversions between the engine types and the core types (C++ only). */
	static kinetics::OneCompartment ToCore(const FKineticsOneCompartment& Model);
	static EKineticsStatus FromCore(kinetics::Status Status);
};
