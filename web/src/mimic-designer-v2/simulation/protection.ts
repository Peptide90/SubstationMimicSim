import type { DrawingDocument, ElectricalSymbol, FaultMetadata, RelayFunction, RelayOutputAction, RelaySettings } from '../drawing/model';
import type { SimulationDerivedState } from './powerFlow';
import { mainTripTargets, relayTripReachesCoil } from '../secondary/ladder';
import { functionSettingA, INSTANTANEOUS_MS, isCurrentFunction, operatingTimeMs } from '../protection/curves';

const earthFaultTypes = new Set(['phase-to-earth', 'A-E', 'B-E', 'C-E', 'A-B-C-E', 'persistent', 'transient', 'high-impedance']);

export interface RelayRuntimeState {
  relayId: string;
  state: RelaySettings['state'];
  pickedUp: boolean;
  tripped: boolean;
  breakerFailActive: boolean;
  reason?: string;
}

export interface RelayStepResult {
  doc: DrawingDocument;
  runtime: Map<string, RelayRuntimeState>;
}

export function deriveRelayRuntime(doc: DrawingDocument, simulation: SimulationDerivedState, now = Date.now()): Map<string, RelayRuntimeState> {
  return new Map(doc.relays.map((relay) => {
    const functionStates = relayFunctions(relay).map((fn) => evaluateRelayFunction(doc, simulation, relay, fn, now));
    const pickedUp = relay.enabled && functionStates.some((state) => state.pickedUp);
    const tripped = relay.enabled && functionStates.some((state) => state.tripped);
    const breakerFailActive = tripped && relay.breakerFailEnabled && primaryTripFailed(doc, relay);
    const reason = functionStates.find((state) => state.pickedUp)?.reason;
    return [relay.id, {
      relayId: relay.id,
      state: relay.enabled ? tripped ? 'tripped' : pickedUp ? 'picked-up' : 'idle' : 'disabled',
      pickedUp,
      tripped,
      breakerFailActive,
      reason
    }];
  }));
}

export function applyRelayProtectionStep(doc: DrawingDocument, simulation: SimulationDerivedState, now = Date.now()): RelayStepResult {
  const runtime = deriveRelayRuntime(doc, simulation, now);
  const openedBreakers = new Set<string>();
  const failedBreakers = new Set<string>();
  const backupBreakers = new Set<string>();
  const failedBackups = new Set<string>();
  const timestamp = new Date(now).toISOString();

  const relays = doc.relays.map((relay) => {
    const state = runtime.get(relay.id);
    if (!state || !relay.enabled || !state.pickedUp) {
      const resetFunctions = relayFunctions(relay).map((fn) => fn.state === 'inactive' ? fn : { ...fn, state: 'reset' as const });
      return relay.state === 'idle' && !relay.pickedUpAt ? { ...relay, functions: resetFunctions } : { ...relay, state: relay.enabled ? 'idle' as const : 'disabled' as const, pickedUpAt: undefined, trippedAt: undefined, resetAt: timestamp, functions: resetFunctions };
    }
    const pickedUpAt = relay.pickedUpAt ?? timestamp;
    const functions = relayFunctions(relay).map((fn) => {
      const fnRuntime = evaluateRelayFunction(doc, simulation, relay, fn, now, Date.parse(pickedUpAt));
      return {
        ...fn,
        state: fnRuntime.tripped ? 'tripped' as const : fnRuntime.pickedUp ? 'timing' as const : 'inactive' as const,
        pickedUpAt: fnRuntime.pickedUp ? fn.pickedUpAt ?? pickedUpAt : undefined,
        trippedAt: fnRuntime.tripped ? fn.trippedAt ?? timestamp : undefined
      };
    });
    if (!state.tripped) return { ...relay, state: 'picked-up' as const, pickedUpAt, functions };

    relayOutputs(relay).forEach((action) => applyRelayOutput(doc, relay, action, openedBreakers, failedBreakers));

    const pickupAge = now - Date.parse(pickedUpAt);
    // Backup trips only if the main breaker has failed to clear the fault once the breaker-fail time has run.
    if (relay.breakerFailEnabled && primaryTripFailed(doc, relay) && pickupAge >= relay.timeDelayMs + relay.breakerFailDelayMs) {
      relay.backupTripTargetBreakerIds.forEach((breakerId) => {
        // The backup trip has its own contact on the backup breaker's trip circuit; it needs that circuit healthy too.
        if (relayTripReachesCoil(doc, breakerId, relay.id) && !breakerDamaged(doc, breakerId)) backupBreakers.add(breakerId);
        else failedBackups.add(breakerId);
      });
    }

    return { ...relay, state: 'tripped' as const, pickedUpAt, trippedAt: relay.trippedAt ?? timestamp, functions };
  });

  const allOpened = new Set([...openedBreakers, ...backupBreakers]);
  const name = (id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.label?.text?.trim() || id;
  // A relay that stays tripped is re-evaluated every step (the real-time loop runs several times a second), so a
  // failure that persists is logged once per trip, not once per step.
  const trippedSince = doc.relays.filter((relay) => relay.state === 'tripped' && relay.trippedAt).map((relay) => relay.trippedAt as string).sort()[0];
  const alreadyLogged = new Set(trippedSince ? doc.operationEvents.filter((event) => event.timestamp >= trippedSince).map((event) => event.message) : []);
  const events = [
    ...doc.relays.flatMap((relay) => {
      const nextRelay = relays.find((item) => item.id === relay.id);
      if (!nextRelay || nextRelay.state === relay.state) return [];
      return [`${nextRelay.name} ${nextRelay.state}`];
    }),
    ...[...openedBreakers].map((id) => `Relay trip opened ${name(id)}`),
    ...[...failedBreakers].map((id) => `Breaker fail detected on ${name(id)}`),
    ...[...backupBreakers].map((id) => `Backup trip opened ${name(id)}`),
    ...[...failedBackups].map((id) => `Backup trip failed on ${name(id)}`)
  ].filter((message) => !alreadyLogged.has(message));

  return {
    doc: {
      ...doc,
      relays,
      objects: {
        ...doc.objects,
        symbols: doc.objects.symbols.map((symbol) =>
          allOpened.has(symbol.id)
            ? { ...symbol, operation: { ...symbol.operation, switchState: 'open', tripped: true, protectionState: 'tripped' } }
            : symbol
        )
      },
      operationEvents: [
        ...doc.operationEvents,
        ...events.map((message, index) => ({ id: `event-${now}-${index}`, timestamp, message }))
      ]
    },
    runtime
  };
}

export function relayFunctions(relay: RelaySettings): RelayFunction[] {
  return relay.functions?.length ? relay.functions : [{
    id: `${relay.id}-fn-${relay.type}`,
    type: relay.type,
    enabled: relay.enabled,
    pickupThreshold: relay.type === 'earth-fault' ? relay.earthFaultPickupA ?? relay.pickupCurrentA : relay.pickupCurrentA,
    timeDelayMs: relay.timeDelayMs,
    instantaneous: false,
    phases: relay.phases,
    requiredInputType: relay.type === 'earth-fault' ? 'earth-residual-current' : 'current',
    logic: relay.type === 'earth-fault' ? 'residual-earth' : 'any-phase',
    state: relay.state === 'picked-up' ? 'picked-up' : relay.state === 'tripped' ? 'tripped' : 'inactive',
    pickedUpAt: relay.pickedUpAt,
    trippedAt: relay.trippedAt
  }];
}

function relayOutputs(relay: RelaySettings): RelayOutputAction[] {
  return relay.outputActions?.length ? relay.outputActions : relay.tripTargetBreakerIds.map((targetObjectId) => ({
    id: `${relay.id}-trip-${targetObjectId}`,
    targetType: 'circuit-breaker',
    targetObjectId,
    action: 'trip-open-breaker'
  }));
}

function evaluateRelayFunction(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings, fn: RelayFunction, now: number, fallbackPickedUpAt?: number) {
  if (!relay.enabled || !fn.enabled) return { pickedUp: false, tripped: false, reason: undefined as string | undefined, operatingTimeMs: undefined as number | undefined };
  const fault = faultInRelayZone(doc, relay, simulation);
  const setting = functionSettingA(relay, fn);
  const pickedUpAt = fn.pickedUpAt ? Date.parse(fn.pickedUpAt) : fallbackPickedUpAt ?? now;
  const timed = (pickedUp: boolean, delayMs: number | undefined) => ({
    pickedUp,
    tripped: pickedUp && delayMs !== undefined && now - pickedUpAt >= delayMs,
    operatingTimeMs: pickedUp ? delayMs : undefined,
    reason: pickedUp ? `${relay.name} ${fn.type} pickup` : undefined
  });
  if (isCurrentFunction(fn.type)) {
    // Phase elements measure phase current; earth elements measure the residual, which balanced load does not produce.
    const measured = fn.type.includes('earth') ? maxZoneResidual(doc, simulation, relay) : maxZoneCurrent(doc, simulation, relay, fn);
    const delay = operatingTimeMs(fn, measured, setting);
    return { ...timed(delay !== undefined, delay), measuredA: measured };
  }
  const maxVoltage = maxZoneVoltage(doc, simulation, relay, fn);
  const thermalActive = fn.type === 'thermal-overload' && maxZoneThermalState(doc, simulation, relay, fn);
  // Unit protection sees an in-zone fault that draws current; restricted earth fault needs it to involve earth.
  const restrictedEarthPickup = fn.type === 'restricted-earth-fault' && Boolean(fault && earthFaultTypes.has(fault.type));
  const overvoltagePickup = fn.type === 'overvoltage' && maxVoltage >= (fn.pickupThreshold ?? 0);
  const undervoltagePickup = fn.type === 'undervoltage' && maxVoltage > 0 && maxVoltage <= (fn.pickupThreshold ?? 0);
  const differentialPickup = fn.type === 'differential' && Boolean(fault);
  const breakerFailPickup = fn.type === 'breaker-fail' && primaryTripFailed(doc, relay);
  const pickedUp = restrictedEarthPickup || overvoltagePickup || undervoltagePickup || thermalActive || differentialPickup || breakerFailPickup;
  return timed(pickedUp, fn.instantaneous ? INSTANTANEOUS_MS : fn.timeDelayMs);
}

function applyRelayOutput(doc: DrawingDocument, relay: RelaySettings, action: RelayOutputAction, openedBreakers: Set<string>, failedBreakers: Set<string>) {
  if (!action.targetObjectId || !['trip-open-breaker', 'apply-lockout'].includes(action.action)) return;
  const target = doc.objects.symbols.find((symbol) => symbol.id === action.targetObjectId);
  if (!target) return;
  if (target.type !== 'circuit-breaker' && action.targetType !== 'source') return;
  if (target.type === 'circuit-breaker' ? breakerWillFail(doc, action.targetObjectId, relay.id) : breakerDamaged(doc, action.targetObjectId)) failedBreakers.add(action.targetObjectId);
  else openedBreakers.add(action.targetObjectId);
}

export function loadScenario(doc: DrawingDocument, scenarioId: string, now = Date.now()): DrawingDocument {
  const scenario = doc.scenarios.find((item) => item.id === scenarioId);
  if (!scenario) return doc;
  const timestamp = new Date(now).toISOString();
  return {
    ...doc,
    activeScenarioId: scenario.id,
    faults: scenario.faults,
    relays: scenario.relays,
    objects: {
      ...doc.objects,
      symbols: doc.objects.symbols.map((symbol) => ({
        ...symbol,
        operation: {
          ...symbol.operation,
          switchState: scenario.initialSwitchStates[symbol.id] ?? symbol.operation?.switchState,
          sourceOn: scenario.initialSourceStates[symbol.id] ?? symbol.operation?.sourceOn,
          tripped: false,
          protectionState: 'idle'
        }
      }))
    },
    operationEvents: [
      ...doc.operationEvents,
      { id: `event-${now}-scenario`, timestamp, message: `Scenario loaded: ${scenario.name}` }
    ]
  };
}

export interface FunctionTiming {
  relayId: string;
  functionId: string;
  type: RelayFunction['type'];
  /** Current the function measures: phase current, or residual for earth elements. Primary amps. */
  measuredA: number;
  settingA: number;
  /** Undefined when the function does not operate. */
  operatingTimeMs?: number;
}

/** What each current function of a relay measures and how long it would take to operate, from the same code that trips. */
export function currentFunctionTimings(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings): FunctionTiming[] {
  if (!relay.enabled) return [];
  return relayFunctions(relay).filter((fn) => fn.enabled && isCurrentFunction(fn.type)).map((fn) => {
    const measuredA = fn.type.includes('earth') ? maxZoneResidual(doc, simulation, relay) : maxZoneCurrent(doc, simulation, relay, fn);
    const settingA = functionSettingA(relay, fn);
    return { relayId: relay.id, functionId: fn.id, type: fn.type, measuredA, settingA, operatingTimeMs: operatingTimeMs(fn, measuredA, settingA) };
  });
}

function faultInRelayZone(doc: DrawingDocument, relay: RelaySettings, simulation?: SimulationDerivedState): FaultMetadata | undefined {
  const zone = relay.zoneId ? doc.protectionZones.find((item) => item.id === relay.zoneId) : undefined;
  const drawing = simulation ? new Map(simulation.faultLevel.faults.map((result) => [result.faultId, result.currentA])) : undefined;
  return doc.faults.find((fault) => {
    if (!fault.active || !fault.phases.some((phase) => relay.phases.includes(phase))) return false;
    // A fault on dead plant draws no current, and no relay can see it.
    if (drawing && !(drawing.get(fault.id)! > 0)) return false;
    if (!zone) return true;
    return Boolean(fault.targetObjectId && zone.assignedObjectIds.includes(fault.targetObjectId));
  });
}

/** The objects a relay measures current through: its CT inputs, else its zone, else everything. */
function measuredObjectIds(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings): string[] {
  const zone = relay.zoneId ? doc.protectionZones.find((item) => item.id === relay.zoneId) : undefined;
  const inputObjectIds = relay.inputs?.filter((input) => ['current', 'earth-residual-current', 'differential-current'].includes(input.quantity) && input.sourceObjectId).map((input) => input.sourceObjectId!) ?? [];
  return inputObjectIds.length ? inputObjectIds : zone?.assignedObjectIds ?? [...simulation.objectSummaries.keys()];
}

function maxZoneResidual(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings): number {
  return Math.max(...measuredObjectIds(doc, simulation, relay).map((objectId) => simulation.objectSummaries.get(objectId)?.residualA ?? 0), 0);
}

function maxZoneCurrent(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings, fn?: RelayFunction): number {
  return Math.max(
    ...measuredObjectIds(doc, simulation, relay).flatMap((objectId) => {
      const summary = simulation.objectSummaries.get(objectId);
      return (fn?.phases?.length ? fn.phases : relay.phases).map((phase) => summary?.phases[phase]?.currentA ?? 0);
    }),
    0
  );
}

function maxZoneVoltage(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings, fn: RelayFunction): number {
  const zone = relay.zoneId ? doc.protectionZones.find((item) => item.id === relay.zoneId) : undefined;
  const inputObjectIds = relay.inputs?.filter((input) => input.quantity === 'voltage' && input.sourceObjectId).map((input) => input.sourceObjectId!) ?? [];
  const objectIds = inputObjectIds.length ? inputObjectIds : zone?.assignedObjectIds ?? [...simulation.objectSummaries.keys()];
  return Math.max(
    ...objectIds.flatMap((objectId) => {
      const summary = simulation.objectSummaries.get(objectId);
      return fn.phases.map((phase) => summary?.phases[phase]?.voltageKv ?? 0);
    }),
    0
  );
}

function maxZoneThermalState(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings, fn: RelayFunction): boolean {
  const zone = relay.zoneId ? doc.protectionZones.find((item) => item.id === relay.zoneId) : undefined;
  const inputObjectIds = relay.inputs?.filter((input) => input.quantity === 'temperature' && input.sourceObjectId).map((input) => input.sourceObjectId!) ?? [];
  const objectIds = inputObjectIds.length ? inputObjectIds : zone?.assignedObjectIds ?? [...simulation.objectSummaries.keys()];
  return objectIds.some((objectId) => {
    const summary = simulation.objectSummaries.get(objectId);
    return summary && ['hot', 'critical'].includes(summary.thermalState) && fn.phases.some((phase) => summary.phases[phase]);
  });
}

function primaryTripFailed(doc: DrawingDocument, relay: RelaySettings): boolean {
  return mainTripTargets(relay).some((breakerId) => breakerWillFail(doc, breakerId, relay.id));
}

/**
 * A breaker fails to clear when it is damaged, or when the relay's trip cannot
 * reach its trip coil — a trip MCB open or the DC supply lost.
 */
function breakerWillFail(doc: DrawingDocument, breakerId: string, relayId: string): boolean {
  return breakerDamaged(doc, breakerId) || !relayTripReachesCoil(doc, breakerId, relayId);
}

function breakerDamaged(doc: DrawingDocument, breakerId: string): boolean {
  const breaker = doc.objects.symbols.find((symbol): symbol is ElectricalSymbol => symbol.id === breakerId);
  return Boolean(breaker?.simulation?.damaged);
}

/**
 * One real-time protection step over the whole document. Returns the same
 * document when nothing changed, so a running simulation does not re-render
 * every tick.
 */
export function stepProtection(doc: DrawingDocument, simulation: SimulationDerivedState, now = Date.now()): DrawingDocument {
  if (!doc.relays.length) return doc;
  const next = applyRelayProtectionStep(doc, simulation, now).doc;
  const relayKey = (d: DrawingDocument) => d.relays.map((relay) => `${relay.state}|${relay.pickedUpAt ?? ''}|${(relay.functions ?? []).map((fn) => fn.state).join(',')}`).join(';');
  const plantKey = (d: DrawingDocument) => d.objects.symbols.map((symbol) => `${symbol.operation?.switchState}|${symbol.operation?.tripped}`).join(';');
  if (next.operationEvents.length === doc.operationEvents.length && relayKey(next) === relayKey(doc) && plantKey(next) === plantKey(doc)) return doc;
  return next;
}
