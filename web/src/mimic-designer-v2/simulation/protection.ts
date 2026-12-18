import type { DrawingDocument, ElectricalSymbol, FaultMetadata, OperationEvent, RelayFunction, RelayOutputAction, RelaySettings } from '../drawing/model';
import type { SimulationDerivedState } from './powerFlow';
import { intertripTargets, mainTripTargets, relayTripReachesCoil } from '../secondary/ladder';
import { functionSettingA, INSTANTANEOUS_MS, isCurrentFunction, operatingTimeMs, relayCtRatio, toPrimary } from '../protection/curves';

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
  const lockedBreakers = new Set<string>();
  const notes: { message: string; source: string; severity: OperationEvent['severity']; relayId?: string; targetObjectId?: string }[] = [];
  const injectionTrips = new Map<string, string>();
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

    // Under secondary injection the test set times the relay and stops on its trip contact.
    const injection = relay.injection;
    if (injection && relay.state !== 'tripped') {
      const operated = functions.filter((fn) => fn.state === 'tripped').map((fn) => evaluateRelayFunction(doc, simulation, relay, fn, now, Date.parse(pickedUpAt)).operatingTimeMs).filter((time): time is number => time !== undefined);
      const timeMs = operated.length ? Math.min(...operated) : now - Date.parse(pickedUpAt);
      notes.push({ message: `Secondary injection: ${relay.name} operated in ${(timeMs / 1000).toFixed(2)} s at ${injection.secondaryA.toFixed(2)} A ${injection.element}`, source: 'relay-test-result', severity: 'info', relayId: relay.id });
    }

    // Trip test links pulled: the relay operates, but nothing outside it does — its trips, intertrips and breaker-fail start are all isolated.
    if (!relay.testLinksOpen) {
      const opened = new Set<string>();
      relayOutputs(relay).forEach((action) => applyRelayOutput(doc, relay, action, opened, failedBreakers, lockedBreakers));
      opened.forEach((id) => { openedBreakers.add(id); if (injection) injectionTrips.set(id, relay.name); });
    }

    const pickupAge = now - Date.parse(pickedUpAt);
    // Backup trips only if the main breaker has failed to clear the fault once the breaker-fail time has run.
    if (!relay.testLinksOpen && relay.breakerFailEnabled && primaryTripFailed(doc, relay) && pickupAge >= relay.timeDelayMs + relay.breakerFailDelayMs) {
      relay.backupTripTargetBreakerIds.forEach((breakerId) => {
        // The backup trip has its own contact on the backup breaker's trip circuit; it needs that circuit healthy too.
        if (relayTripReachesCoil(doc, breakerId, relay.id) && !breakerDamaged(doc, breakerId)) backupBreakers.add(breakerId);
        else failedBackups.add(breakerId);
      });
    }

    return { ...relay, state: 'tripped' as const, pickedUpAt, trippedAt: relay.trippedAt ?? timestamp, functions, injection: undefined };
  });
  injectionTrips.forEach((relayName, breakerId) => notes.push({ message: `${doc.objects.symbols.find((symbol) => symbol.id === breakerId)?.label?.text?.trim() || breakerId} tripped by secondary injection on ${relayName}: the trip links were in`, source: 'injection-trip', severity: 'alarm', targetObjectId: breakerId }));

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
    ...[...failedBreakers].map((id) => (isIntertripTarget(doc, id) ? `Intertrip to ${name(id)} not received` : `Breaker fail detected on ${name(id)}`)),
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
            ? { ...symbol, operation: { ...symbol.operation, switchState: 'open', tripped: true, protectionState: 'tripped', ...(lockedBreakers.has(symbol.id) ? { lockout: true } : {}) } }
            : symbol
        )
      },
      operationEvents: [
        ...doc.operationEvents,
        ...events.map((message, index) => ({ id: `event-${now}-${index}`, timestamp, message })),
        ...[...lockedBreakers].filter((id) => allOpened.has(id) && !doc.objects.symbols.find((symbol) => symbol.id === id)?.operation?.lockout).map((id, index) => ({ id: `event-${now}-lockout-${index}`, timestamp, message: `Lockout (86) operated on ${name(id)}: close blocked until reset`, source: 'lockout', severity: 'protection' as const, targetObjectId: id })),
        ...notes.map((note, index) => ({ id: `event-${now}-note-${index}`, timestamp, message: note.message, source: note.source, severity: note.severity, targetObjectId: note.targetObjectId ?? note.relayId }))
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
    const measured = measuredCurrent(doc, simulation, relay, fn);
    const delay = operatingTimeMs(fn, measured, setting);
    // A blocked element picks up and times, but may not trip while a blocking relay sees the fault.
    const blocked = delay !== undefined && blockingRelay(doc, simulation, fn) !== undefined;
    return { ...timed(delay !== undefined, blocked ? undefined : delay), measuredA: measured };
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

function applyRelayOutput(doc: DrawingDocument, relay: RelaySettings, action: RelayOutputAction, openedBreakers: Set<string>, failedBreakers: Set<string>, lockedBreakers: Set<string>) {
  if (!action.targetObjectId || !['trip-open-breaker', 'apply-lockout'].includes(action.action)) return;
  const target = doc.objects.symbols.find((symbol) => symbol.id === action.targetObjectId);
  if (!target) return;
  if (target.type !== 'circuit-breaker' && action.targetType !== 'source') return;
  if (target.type === 'circuit-breaker' ? breakerWillFail(doc, action.targetObjectId, relay.id) : breakerDamaged(doc, action.targetObjectId)) failedBreakers.add(action.targetObjectId);
  else {
    openedBreakers.add(action.targetObjectId);
    // Lockout (86) holds the breaker open until someone investigates and resets it.
    if (action.action === 'apply-lockout') lockedBreakers.add(action.targetObjectId);
  }
}

function isIntertripTarget(doc: DrawingDocument, breakerId: string): boolean {
  return doc.relays.some((relay) => intertripTargets(relay).includes(breakerId));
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
  /** The relay blocking this element, when a blocking scheme holds it. */
  blockedBy?: string;
}

/**
 * What a current element measures. Phase elements see phase current; earth
 * elements the residual, which balanced load does not produce. Under secondary
 * injection the test set replaces the CTs: a three-phase injection reaches the
 * phase elements only, a single-phase one the phase and earth elements both.
 */
function measuredCurrent(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings, fn: RelayFunction): number {
  if (relay.injection) {
    const primary = toPrimary(relay.injection.secondaryA, relayCtRatio(doc, relay.id)) ?? relay.injection.secondaryA;
    return fn.type.includes('earth') && relay.injection.element !== 'earth' ? 0 : primary;
  }
  return fn.type.includes('earth') ? maxZoneResidual(doc, simulation, relay) : maxZoneCurrent(doc, simulation, relay, fn);
}

/** A relay named in the element's blocking scheme that currently sees a fault (any current element over its setting). */
function blockingRelay(doc: DrawingDocument, simulation: SimulationDerivedState, fn: RelayFunction): RelaySettings | undefined {
  return (fn.blockedByRelayIds ?? []).map((id) => doc.relays.find((relay) => relay.id === id)).find((relay): relay is RelaySettings => Boolean(relay?.enabled && relayFunctions(relay).some((other) => other.enabled && isCurrentFunction(other.type) && measuredCurrent(doc, simulation, relay, other) >= functionSettingA(relay, other))));
}

/** What each current function of a relay measures and how long it would take to operate, from the same code that trips. */
export function currentFunctionTimings(doc: DrawingDocument, simulation: SimulationDerivedState, relay: RelaySettings): FunctionTiming[] {
  if (!relay.enabled) return [];
  return relayFunctions(relay).filter((fn) => fn.enabled && isCurrentFunction(fn.type)).map((fn) => {
    const measuredA = measuredCurrent(doc, simulation, relay, fn);
    const settingA = functionSettingA(relay, fn);
    const time = operatingTimeMs(fn, measuredA, settingA);
    const blockedBy = time !== undefined ? blockingRelay(doc, simulation, fn) : undefined;
    return { relayId: relay.id, functionId: fn.id, type: fn.type, measuredA, settingA, operatingTimeMs: blockedBy ? undefined : time, blockedBy: blockedBy?.id };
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
  // Breaker fail protects the local breaker; a remote breaker tripped by intertrip has its own.
  const remote = intertripTargets(relay);
  return mainTripTargets(relay).filter((breakerId) => !remote.includes(breakerId)).some((breakerId) => breakerWillFail(doc, breakerId, relay.id));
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
