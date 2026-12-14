// @provenance new

/** Every scenario, by name. Names are unique across the groups (checked by scenarios.test.ts). */
import { adapterScenarios } from './adapter.ts';
import { configScenarios } from './config.ts';
import { corpusScenarios } from './corpus.ts';
import { guardScenarios } from './guard.ts';
import { probeScenarios } from './probe.ts';
import type { Scenario } from './lib.ts';

export const groups = {
  guard: guardScenarios,
  corpus: corpusScenarios,
  adapter: adapterScenarios,
  config: configScenarios,
  probe: probeScenarios,
} as const;

export const scenarios = {
  ...guardScenarios,
  ...corpusScenarios,
  ...adapterScenarios,
  ...configScenarios,
  ...probeScenarios,
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof scenarios;
