// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-26, M-11-27, M-11-28

// Automation tests for the Kinetics plugin, run from the editor's Session
// Frontend (Automation tab) or with "Automation RunTests Kinetics". They
// exercise the Blueprint adapter end to end and compare it with the core called
// directly. Reference values are hand-derived from the model equations; the
// exponentials here are the test's own, independent of the core.
// Synthetic parameters: V = 10 L, dose 100 mg, elimination half-life 1 h.

#include "CoreMinimal.h"
#include "Misc/AutomationTest.h"
#include "KineticsLibrary.h"
#include "kinetics/one_compartment.hpp"

#include <limits>

#if WITH_DEV_AUTOMATION_TESTS

namespace KineticsTestUtil
{
	constexpr double Ln2 = 0.69314718055994530942;
	constexpr double VolumeL = 10.0;
	constexpr double DoseMg = 100.0;
	constexpr double HalfLifeSeconds = 3600.0;

	FKineticsOneCompartment MakeModel(double Elimination, double Absorption)
	{
		FKineticsOneCompartment M;
		M.VolumeOfDistribution_L = VolumeL;
		M.EliminationRate_PerSecond = Elimination;
		M.AbsorptionRate_PerSecond = Absorption;
		return M;
	}

	bool Near(double A, double B, double Rel, double Abs = 0.0)
	{
		return FMath::IsFinite(A) && FMath::IsFinite(B) && FMath::Abs(A - B) <= Rel * FMath::Abs(B) + Abs;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FKineticsIvBolusTest, "Kinetics.OneCompartment.IvBolus",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FKineticsIvBolusTest::RunTest(const FString& Parameters)
{
	using namespace KineticsTestUtil;
	const double K = Ln2 / HalfLifeSeconds;
	const FKineticsOneCompartment Iv = MakeModel(K, 0.0);
	EKineticsStatus Status = EKineticsStatus::NonFiniteResult;

	// C(0) = D/V = 10; C(t_half) = 5.
	const double C0 = UKineticsLibrary::Concentration(Iv, DoseMg, 0.0, Status);
	TestTrue(TEXT("C(0) = D/V = 10 mg/L"), Status == EKineticsStatus::Ok && Near(C0, 10.0, 1e-15));
	const double CHalf = UKineticsLibrary::Concentration(Iv, DoseMg, HalfLifeSeconds, Status);
	TestTrue(TEXT("C(t_half) = 5 mg/L"), Status == EKineticsStatus::Ok && Near(CHalf, 5.0, 1e-13));
	const double CLater = UKineticsLibrary::Concentration(Iv, DoseMg, 2.0 * HalfLifeSeconds, Status);
	TestTrue(TEXT("decreasing over time"), C0 > CHalf && CHalf > CLater);

	// Negative elapsed time: the dose has not been given yet.
	const double CBefore = UKineticsLibrary::Concentration(Iv, DoseMg, -10.0, Status);
	TestTrue(TEXT("t < 0 -> 0 (dose not yet given), status Ok"), Status == EKineticsStatus::Ok && CBefore == 0.0);

	// Superposition: 100 mg at 0 and at t_half; at t_half, 5 + 10 = 15 mg/L.
	TArray<FKineticsDose> Doses;
	Doses.Add({ DoseMg, 0.0 });
	Doses.Add({ DoseMg, HalfLifeSeconds });
	const double CSum = UKineticsLibrary::ConcentrationFromDoses(Iv, Doses, HalfLifeSeconds, Status);
	TestTrue(TEXT("superposition = 15 mg/L"), Status == EKineticsStatus::Ok && Near(CSum, 15.0, 1e-13));
	const double CFirstOnly = UKineticsLibrary::ConcentrationFromDoses(Iv, Doses, 1800.0, Status);
	TestTrue(TEXT("a future dose does not contribute"), Near(CFirstOnly, 10.0 * FMath::Exp(-K * 1800.0), 1e-14));

	// AUC(0, inf) = D / (V k).
	const double Auc = UKineticsLibrary::AreaUnderCurveToInfinity(Iv, DoseMg, Status);
	TestTrue(TEXT("AUC = D/(V k)"), Status == EKineticsStatus::Ok && Near(Auc, DoseMg / (VolumeL * K), 1e-15));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FKineticsOralAbsorptionTest, "Kinetics.OneCompartment.OralAbsorption",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FKineticsOralAbsorptionTest::RunTest(const FString& Parameters)
{
	using namespace KineticsTestUtil;
	EKineticsStatus Status = EKineticsStatus::NonFiniteResult;

	// Regression for the absolute-threshold defect: half-life 4 h, ka = 2k. Then
	// t_max = ln 2 / k = 14400 s and C_max = D / (2 V) = 5 mg/L for every k.
	const double KSlow = Ln2 / 14400.0;
	const FKineticsOneCompartment Slow = MakeModel(KSlow, 2.0 * KSlow);
	TestTrue(TEXT("oral C(0) = 0"), UKineticsLibrary::Concentration(Slow, DoseMg, 0.0, Status) == 0.0);
	const double CAtPeak = UKineticsLibrary::Concentration(Slow, DoseMg, 14400.0, Status);
	TestTrue(TEXT("half-life 4 h, ka = 2k: C(14400 s) = 5 mg/L"), Status == EKineticsStatus::Ok && Near(CAtPeak, 5.0, 1e-12));

	double PeakTime = 0.0, PeakValue = 0.0;
	Status = UKineticsLibrary::PeakOfSingleDose(Slow, DoseMg, PeakTime, PeakValue);
	TestTrue(TEXT("ka = 2k: t_max = ln 2 / k = 14400 s"), Status == EKineticsStatus::Ok && Near(PeakTime, 14400.0, 1e-12));
	TestTrue(TEXT("ka = 2k: C_max = 5 mg/L"), Near(PeakValue, 5.0, 1e-12));
	TestTrue(TEXT("C is lower 1% before and after t_max"),
		UKineticsLibrary::Concentration(Slow, DoseMg, 0.99 * PeakTime, Status) < PeakValue
			&& UKineticsLibrary::Concentration(Slow, DoseMg, 1.01 * PeakTime, Status) < PeakValue);

	// ka == k: t_max = 1 / k and C_max = (D/V) / e.
	const double K = Ln2 / HalfLifeSeconds;
	Status = UKineticsLibrary::PeakOfSingleDose(MakeModel(K, K), DoseMg, PeakTime, PeakValue);
	TestTrue(TEXT("ka = k: t_max = 1/k"), Status == EKineticsStatus::Ok && Near(PeakTime, 1.0 / K, 1e-12));
	TestTrue(TEXT("ka = k: C_max = (D/V)/e"), Near(PeakValue, 10.0 * FMath::Exp(-1.0), 1e-12));

	// No elimination: concentration rises towards D/V with no finite peak.
	Status = UKineticsLibrary::PeakOfSingleDose(MakeModel(0.0, K), DoseMg, PeakTime, PeakValue);
	TestTrue(TEXT("k = 0 with absorption: Unbounded, zeros"), Status == EKineticsStatus::Unbounded && PeakTime == 0.0 && PeakValue == 0.0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FKineticsContinuityTest, "Kinetics.OneCompartment.ContinuityNearEqualRates",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FKineticsContinuityTest::RunTest(const FString& Parameters)
{
	using namespace KineticsTestUtil;
	// ka = k (1 +- 10^-e): |C - C_lim| / C_lim <= eps (1 + k t) + 4e-15, where
	// C_lim = (D/V) k t exp(-k t) is the ka == k limit.
	const double Rates[] = { Ln2 / 1e6, Ln2 / HalfLifeSeconds, 1.0 };
	bool bAllBounded = true;
	for (const double K : Rates)
	{
		for (const double KT : { 0.25, 1.0, 5.0 })
		{
			const double T = KT / K;
			const double Limit = DoseMg / VolumeL * K * T * FMath::Exp(-K * T);
			for (int32 E = 0; E <= 15; ++E)
			{
				const double Eps = E == 0 ? 0.0 : FMath::Pow(10.0, -static_cast<double>(E));
				for (const double Sign : { 1.0, -1.0 })
				{
					EKineticsStatus Status = EKineticsStatus::NonFiniteResult;
					const double C = UKineticsLibrary::Concentration(MakeModel(K, K * (1.0 + Sign * Eps)), DoseMg, T, Status);
					const bool bBounded = Status == EKineticsStatus::Ok && FMath::IsFinite(C)
						&& FMath::Abs(C - Limit) / Limit <= Eps * (1.0 + KT) + 4e-15;
					if (!bBounded)
					{
						AddError(FString::Printf(TEXT("k = %.6g, k t = %.2f, eps = %.0e: C = %.17g, limit %.17g"), K, KT, Eps, C, Limit));
					}
					bAllBounded = bAllBounded && bBounded;
				}
			}
		}
	}
	TestTrue(TEXT("continuous across ka == k for three rates over six orders of magnitude"), bAllBounded);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FKineticsAdapterParityTest, "Kinetics.OneCompartment.AdapterCoreParity",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FKineticsAdapterParityTest::RunTest(const FString& Parameters)
{
	using namespace KineticsTestUtil;
	const double K = Ln2 / HalfLifeSeconds;

	// The adapter returns exactly what the core returns (bit for bit) at fixed points.
	bool bSame = true;
	for (const double Ratio : { 0.0, 0.3, 1.0, 1.0 + 1e-9, 2.0, 7.5 })
	{
		const FKineticsOneCompartment Model = MakeModel(K, Ratio * K);
		const kinetics::OneCompartment Core = UKineticsLibrary::ToCore(Model);
		for (const double T : { -5.0, 0.0, 1.0, 600.0, 3600.0, 36000.0 })
		{
			EKineticsStatus Status = EKineticsStatus::NonFiniteResult;
			const double ViaAdapter = UKineticsLibrary::Concentration(Model, DoseMg, T, Status);
			const kinetics::Result Direct = kinetics::concentration(Core, DoseMg, T);
			bSame = bSame && ViaAdapter == Direct.value && Status == UKineticsLibrary::FromCore(Direct.status);
		}
		TArray<FKineticsDose> Doses;
		Doses.Add({ 50.0, 0.0 });
		Doses.Add({ 80.0, 7200.0 });
		Doses.Add({ 20.0, 9000.0 });
		const kinetics::Dose CoreDoses[] = { { 50.0, 0.0 }, { 80.0, 7200.0 }, { 20.0, 9000.0 } };
		EKineticsStatus Status = EKineticsStatus::NonFiniteResult;
		const double ViaAdapter = UKineticsLibrary::ConcentrationFromDoses(Model, Doses, 10000.0, Status);
		const kinetics::Result Direct = kinetics::concentration_from_doses(Core, CoreDoses, 3, 10000.0);
		bSame = bSame && ViaAdapter == Direct.value && Status == EKineticsStatus::Ok;
	}
	TestTrue(TEXT("adapter results equal core results bit for bit"), bSame);

	// Every core status maps to its own adapter status, and each is reachable through the adapter.
	const double NaN = std::numeric_limits<double>::quiet_NaN();
	struct FCase { FKineticsOneCompartment Model; double Dose; double Time; EKineticsStatus Expected; const TCHAR* Label; };
	const FCase Cases[] = {
		{ MakeModel(K, 0.0), DoseMg, 10.0, EKineticsStatus::Ok, TEXT("valid") },
		{ FKineticsOneCompartment{}, DoseMg, 10.0, EKineticsStatus::Ok, TEXT("defaults (V = 1, k = 0, IV)") },
		{ MakeModel(-K, 0.0), DoseMg, 10.0, EKineticsStatus::InvalidEliminationRate, TEXT("k < 0") },
		{ MakeModel(K, NaN), DoseMg, 10.0, EKineticsStatus::InvalidAbsorptionRate, TEXT("ka = NaN") },
		{ MakeModel(K, 0.0), -1.0, 10.0, EKineticsStatus::InvalidDose, TEXT("dose < 0") },
		{ MakeModel(K, 0.0), DoseMg, NaN, EKineticsStatus::InvalidTime, TEXT("time = NaN") },
	};
	for (const FCase& Case : Cases)
	{
		EKineticsStatus Status = EKineticsStatus::NonFiniteResult;
		const double Value = UKineticsLibrary::Concentration(Case.Model, Case.Dose, Case.Time, Status);
		TestTrue(FString::Printf(TEXT("%s -> expected status"), Case.Label), Status == Case.Expected);
		TestTrue(FString::Printf(TEXT("%s -> value 0 unless Ok"), Case.Label), Status == EKineticsStatus::Ok || Value == 0.0);
	}
	FKineticsOneCompartment ZeroVolume = MakeModel(K, 0.0);
	ZeroVolume.VolumeOfDistribution_L = 0.0;
	EKineticsStatus Status = EKineticsStatus::Ok;
	TestTrue(TEXT("V = 0 -> InvalidVolume, value 0 (fail closed)"),
		UKineticsLibrary::Concentration(ZeroVolume, DoseMg, 0.0, Status) == 0.0 && Status == EKineticsStatus::InvalidVolume);
	UKineticsLibrary::AreaUnderCurveToInfinity(MakeModel(0.0, 0.0), DoseMg, Status);
	TestTrue(TEXT("k = 0 -> AUC Unbounded"), Status == EKineticsStatus::Unbounded);
	FKineticsOneCompartment TinyVolume = MakeModel(K, 0.0);
	TinyVolume.VolumeOfDistribution_L = 1e-300;
	UKineticsLibrary::Concentration(TinyVolume, 1e300, 0.0, Status);
	TestTrue(TEXT("overflow -> NonFiniteResult"), Status == EKineticsStatus::NonFiniteResult);

	const kinetics::Status AllCore[] = { kinetics::Status::ok, kinetics::Status::invalid_volume, kinetics::Status::invalid_elimination,
		kinetics::Status::invalid_absorption, kinetics::Status::invalid_dose, kinetics::Status::invalid_time, kinetics::Status::unbounded,
		kinetics::Status::non_finite_result };
	TSet<EKineticsStatus> Seen;
	for (const kinetics::Status S : AllCore) { Seen.Add(UKineticsLibrary::FromCore(S)); }
	TestEqual(TEXT("eight core statuses map to eight distinct adapter statuses"), Seen.Num(), 8);
	return true;
}

#endif // WITH_DEV_AUTOMATION_TESTS
