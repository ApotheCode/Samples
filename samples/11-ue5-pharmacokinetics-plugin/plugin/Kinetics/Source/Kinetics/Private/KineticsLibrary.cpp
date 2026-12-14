// @provenance new

#include "KineticsLibrary.h"

kinetics::OneCompartment UKineticsLibrary::ToCore(const FKineticsOneCompartment& Model)
{
	kinetics::OneCompartment Out;
	Out.volume_l = Model.VolumeOfDistribution_L;
	Out.elimination_per_s = Model.EliminationRate_PerSecond;
	Out.absorption_per_s = Model.AbsorptionRate_PerSecond;
	return Out;
}

EKineticsStatus UKineticsLibrary::FromCore(kinetics::Status Status)
{
	switch (Status)
	{
	case kinetics::Status::ok: return EKineticsStatus::Ok;
	case kinetics::Status::invalid_volume: return EKineticsStatus::InvalidVolume;
	case kinetics::Status::invalid_elimination: return EKineticsStatus::InvalidEliminationRate;
	case kinetics::Status::invalid_absorption: return EKineticsStatus::InvalidAbsorptionRate;
	case kinetics::Status::invalid_dose: return EKineticsStatus::InvalidDose;
	case kinetics::Status::invalid_time: return EKineticsStatus::InvalidTime;
	case kinetics::Status::unbounded: return EKineticsStatus::Unbounded;
	case kinetics::Status::non_finite_result: return EKineticsStatus::NonFiniteResult;
	}
	// An unmapped status (a newer core) is reported as a failure, never as Ok.
	return EKineticsStatus::NonFiniteResult;
}

double UKineticsLibrary::Concentration(const FKineticsOneCompartment& Model, double Dose_mg, double ElapsedSeconds,
	EKineticsStatus& Status)
{
	const kinetics::Result Result = kinetics::concentration(ToCore(Model), Dose_mg, ElapsedSeconds);
	Status = FromCore(Result.status);
	return Result.value;
}

double UKineticsLibrary::ConcentrationFromDoses(const FKineticsOneCompartment& Model, const TArray<FKineticsDose>& Doses,
	double TimeSeconds, EKineticsStatus& Status)
{
	TArray<kinetics::Dose, TInlineAllocator<16>> CoreDoses;
	CoreDoses.Reserve(Doses.Num());
	for (const FKineticsDose& Dose : Doses)
	{
		kinetics::Dose& Out = CoreDoses.AddDefaulted_GetRef();
		Out.amount_mg = Dose.Amount_mg;
		Out.time_s = Dose.TimeSeconds;
	}
	const kinetics::Result Result = kinetics::concentration_from_doses(
		ToCore(Model), CoreDoses.GetData(), static_cast<std::size_t>(CoreDoses.Num()), TimeSeconds);
	Status = FromCore(Result.status);
	return Result.value;
}

EKineticsStatus UKineticsLibrary::PeakOfSingleDose(const FKineticsOneCompartment& Model, double Dose_mg,
	double& PeakTimeSeconds, double& PeakConcentration_mgPerL)
{
	kinetics::Peak Peak;
	const kinetics::Status Status = kinetics::peak(ToCore(Model), Dose_mg, Peak);
	PeakTimeSeconds = Peak.time_s;
	PeakConcentration_mgPerL = Peak.concentration_mg_per_l;
	return FromCore(Status);
}

double UKineticsLibrary::AreaUnderCurveToInfinity(const FKineticsOneCompartment& Model, double Dose_mg, EKineticsStatus& Status)
{
	const kinetics::Result Result = kinetics::auc_to_infinity(ToCore(Model), Dose_mg);
	Status = FromCore(Result.status);
	return Result.value;
}
