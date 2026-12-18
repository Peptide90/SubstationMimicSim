import type { DrawingDocument, FaultMetadata, FaultType, RelayFunction, RelaySettings } from '../drawing/model';
import { createFault } from '../faults/faults';
import { deriveSimulationState, type SimulationDerivedState } from '../simulation/powerFlow';
import { currentFunctionTimings, relayFunctions, type FunctionTiming } from '../simulation/protection';
import { mainTripTargets } from '../secondary/ladder';
import { buildGraph } from '../topology/graph';
import { deriveOperationState } from '../topology/operation';

/**
 * Grading and discrimination: for one fault, which relays see it, in what order
 * they sit between the source and the fault, how long each takes, and whether
 * the one nearest the fault clears it with enough margin before the next one
 * back does.
 *
 * Operating times come from the protection engine's own functions
 * (`currentFunctionTimings`), so the analysis cannot disagree with what trips.
 */

/** Breaker opening + relay overshoot + errors: a common grading margin for numerical relays. */
export const DEFAULT_GRADING_MARGIN_MS = 300;

export interface GradingRelay {
  relay: RelaySettings;
  breakerId: string;
  /** Position between the source (0) and the fault. */
  position: number;
  /** The fastest of the relay's current functions for this fault. */
  timing?: FunctionTiming;
  timings: FunctionTiming[];
}

export interface GradingPair {
  downstream: GradingRelay;
  upstream: GradingRelay;
  marginMs?: number;
  ok: boolean;
  problem?: string;
}

export interface GradingAnalysis {
  fault: FaultMetadata;
  faultCurrentA: number;
  /** Nearest the fault first. */
  relays: GradingRelay[];
  /** Relays that see the fault but whose breakers are not between the source and the fault. */
  elsewhere: GradingRelay[];
  pairs: GradingPair[];
  /** The relay that operates first, and whether it is the right one (nearest the fault). */
  firstToOperate?: GradingRelay;
  discriminates: boolean;
  requiredMarginMs: number;
  simulation: SimulationDerivedState;
}

export interface HypotheticalFault {
  objectId: string;
  type: FaultType;
}

export const sameFaultSpec = (a?: HypotheticalFault, b?: HypotheticalFault) => a?.objectId === b?.objectId && a?.type === b?.type;

function deriveFor(doc: DrawingDocument): SimulationDerivedState {
  const graph = buildGraph(doc);
  return deriveSimulationState(doc, graph, deriveOperationState(doc, graph));
}

/**
 * Analyse grading for the first active fault, or for a hypothetical fault placed
 * on the given object (studied on a copy: the drawing is not changed).
 */
export function analyseGrading(doc: DrawingDocument, hypothetical?: HypotheticalFault, requiredMarginMs = DEFAULT_GRADING_MARGIN_MS): GradingAnalysis | undefined {
  let studied = doc;
  let fault = doc.faults.find((item) => item.active);
  if (hypothetical) {
    fault = { ...createFault(hypothetical.objectId, hypothetical.type), id: 'grading-study-fault', label: 'Study fault' };
    // Study the fault alone: other faults would mix their currents into it.
    studied = { ...doc, faults: [fault] };
  }
  if (!fault) return undefined;
  const simulation = deriveFor(studied);
  const result = simulation.faultLevel.faults.find((item) => item.faultId === fault!.id);
  const path = [...(result?.contributions ?? [])].sort((a, b) => b.currentPu - a.currentPu)[0]?.objectIds ?? [];

  const all: GradingRelay[] = studied.relays.flatMap((relay) => {
    const timings = currentFunctionTimings(studied, simulation, relay);
    if (!timings.length) return [];
    const operating = timings.filter((timing) => timing.operatingTimeMs !== undefined).sort((a, b) => a.operatingTimeMs! - b.operatingTimeMs!);
    const breakerId = mainTripTargets(relay)[0] ?? '';
    return [{ relay, breakerId, position: path.indexOf(breakerId), timing: operating[0] ?? timings.sort((a, b) => b.measuredA / b.settingA - a.measuredA / a.settingA)[0], timings }];
  });
  const relays = all.filter((item) => item.position >= 0).sort((a, b) => b.position - a.position);
  const elsewhere = all.filter((item) => item.position < 0 && item.timing?.operatingTimeMs !== undefined);

  const pairs: GradingPair[] = relays.slice(1).map((upstream, index) => {
    const downstream = relays[index];
    const down = downstream.timing?.operatingTimeMs;
    const up = upstream.timing?.operatingTimeMs;
    if (down === undefined) return { downstream, upstream, ok: up === undefined, problem: up === undefined ? undefined : `${downstream.relay.name} does not see this fault (below its setting), so ${upstream.relay.name} clears it and disconnects more than it needs to.` };
    if (up === undefined) return { downstream, upstream, ok: true };
    const marginMs = up - down;
    if (marginMs < 0) return { downstream, upstream, marginMs, ok: false, problem: `${upstream.relay.name} operates before ${downstream.relay.name}: discrimination is lost.` };
    if (marginMs < requiredMarginMs) return { downstream, upstream, marginMs, ok: false, problem: `Margin ${(marginMs / 1000).toFixed(2)} s is under ${(requiredMarginMs / 1000).toFixed(2)} s: a slow breaker on ${downstream.relay.name}'s side could let ${upstream.relay.name} trip too.` };
    return { downstream, upstream, marginMs, ok: true };
  });

  const operating = [...relays, ...elsewhere].filter((item) => item.timing?.operatingTimeMs !== undefined).sort((a, b) => a.timing!.operatingTimeMs! - b.timing!.operatingTimeMs!);
  const firstToOperate = operating[0];
  const nearestOperating = relays.find((item) => item.timing?.operatingTimeMs !== undefined);
  return {
    fault,
    faultCurrentA: result?.currentA ?? 0,
    relays,
    elsewhere,
    pairs,
    firstToOperate,
    discriminates: Boolean(firstToOperate && nearestOperating && firstToOperate.relay.id === nearestOperating.relay.id && relays[0]?.relay.id === nearestOperating.relay.id) && pairs.every((pair) => pair.ok),
    requiredMarginMs,
    simulation
  };
}

/** Relay functions with stored ids, so a settings edit has something to change on a relay that only had legacy fields. */
export function materialiseFunctions(relay: RelaySettings): RelaySettings {
  return relay.functions?.length ? relay : { ...relay, functions: relayFunctions(relay) };
}

export function updateRelayFunction(doc: DrawingDocument, relayId: string, functionId: string, patch: Partial<RelayFunction>): DrawingDocument {
  return {
    ...doc,
    relays: doc.relays.map((relay) => {
      if (relay.id !== relayId) return relay;
      const materialised = materialiseFunctions(relay);
      return { ...materialised, functions: materialised.functions!.map((fn) => (fn.id === functionId ? { ...fn, ...patch } : fn)) };
    })
  };
}

/** The relay's CT ratio: a ratio on its current input, else the CT symbol it reads. */
export function relayCtRatio(doc: DrawingDocument, relayId: string): string | undefined {
  const relay = doc.relays.find((item) => item.id === relayId);
  const input = relay?.inputs?.find((item) => item.quantity === 'current' || item.quantity === 'earth-residual-current');
  if (input?.ctRatio) return input.ctRatio;
  return input?.sourceObjectId ? doc.objects.symbols.find((item) => item.id === input.sourceObjectId)?.engineering?.ctRatio : undefined;
}
