import type { BreakerCommand, ContactSource, ControlLocation, DrawingDocument, LearningTier, SecondaryCircuit, SecondaryCircuitKind } from '../drawing/model';
import { isTierAtLeast } from '../learning/tiers';
import { deviceLabel, type CircuitRole, type SecondaryConvention } from './conventions';
import { circuitsFor, evaluateCircuit, GENERIC_SCHEME_NOTE, resolveSecondary, type CircuitEvaluation } from './ladder';
import { evaluateInterlock, resolveInterlocks } from './interlocks';
import type { OperationState } from '../topology/operation';
import type { TopologyGraph } from '../topology/types';

/**
 * A trip and close sheet for one breaker, generated from the evaluated
 * circuits. Every element on it is evaluated by secondary/ladder.ts, so the
 * sheet shows exactly what decides whether a coil energises — and nothing
 * else.
 */

/** What clicking an element does, if anything. */
export type ElementAction =
  | { kind: 'toggle-local-remote'; switchId: string }
  | { kind: 'command'; breakerId: string; command: BreakerCommand; location: ControlLocation }
  | { kind: 'toggle-override'; objectId: string }
  | { kind: 'toggle-test-link'; relayId: string }
  | { kind: 'toggle-channel'; relayId: string };

export interface SheetElement {
  id: string;
  role: CircuitRole;
  code?: string;
  name: string;
  /** What this particular contact is, e.g. which relay. */
  detail?: string;
  /** Drawn normally open or normally closed. */
  normally: 'open' | 'closed';
  conducts: boolean;
  /** Current reaches this element: supplied and every contact before it conducts. */
  live: boolean;
  action?: ElementAction;
}

export interface SheetRung {
  id: string;
  /** The plant this rung's coil acts on or permits. */
  objectId: string;
  elements: SheetElement[];
  coil: { role: 'trip-coil' | 'close-coil' | 'interlock-permissive'; code?: string; name: string; detail?: string; energised: boolean };
  energised: boolean;
}

export interface SheetCircuit {
  id: string;
  name: string;
  kind: SecondaryCircuitKind;
  /** Trip circuits only: what trip circuit supervision reports. */
  supervision?: 'healthy' | 'alarm';
  supplied: boolean;
  deadBecause?: 'supply' | 'mcb';
  supply: { id: string; code?: string; name: string; detail: string; healthy: boolean };
  mcb: { id: string; code?: string; name: string; detail: string; closed: boolean };
  rungs: SheetRung[];
}

export interface LadderSheet {
  title: string;
  /** The breaker a trip & close sheet is for; absent on the interlocking sheet. */
  objectId?: string;
  convention: SecondaryConvention;
  circuits: SheetCircuit[];
  localRemote?: { id: string; position: ControlLocation };
  notes: string[];
}

function roleFor(doc: DrawingDocument, source: ContactSource): { role: CircuitRole; normally: 'open' | 'closed' } {
  switch (source.kind) {
    case 'plant-aux': {
      const type = doc.objects.symbols.find((symbol) => symbol.id === source.objectId)?.type;
      const prefix = type === 'disconnector' ? 'ds-' : type === 'earth-switch' ? 'es-' : '';
      return source.contact === 'a' ? { role: `${prefix}aux-a` as CircuitRole, normally: 'open' } : { role: `${prefix}aux-b` as CircuitRole, normally: 'closed' };
    }
    case 'relay-trip': return { role: 'relay-trip-contact', normally: 'open' };
    case 'command': return { role: source.location === 'remote' ? 'remote-control' : 'local-control', normally: 'open' };
    case 'local-remote': return { role: 'local-remote', normally: 'open' };
    case 'lockout': return { role: 'lockout-contact', normally: 'closed' };
    case 'voltage-absent': return { role: 'voltage-absent', normally: 'closed' };
    case 'interlock-override': return { role: 'interlock-override', normally: 'open' };
    case 'test-link': return { role: 'test-link', normally: 'closed' };
    case 'intertrip-receive': return { role: 'intertrip-receive', normally: 'open' };
  }
}

interface SheetContext {
  doc: DrawingDocument;
  tier: LearningTier;
  convention: SecondaryConvention;
}

const symbolName = (doc: DrawingDocument, id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.label?.text?.trim() || id;

function detailFor({ doc, tier }: SheetContext, source: ContactSource): string | undefined {
  if (!isTierAtLeast(tier, 'Student')) return undefined;
  switch (source.kind) {
    case 'plant-aux': return symbolName(doc, source.objectId);
    case 'relay-trip': {
      const relay = doc.relays.find((item) => item.id === source.relayId)?.name ?? source.relayId;
      return source.path === 'backup' ? `${relay} (breaker fail)` : relay;
    }
    case 'command': return `${source.command} ${source.location === 'remote' ? 'from control room' : 'at the panel'}`;
    case 'local-remote': return `closed at ${source.position === 'remote' ? 'Remote' : 'Local'}`;
    case 'lockout': return symbolName(doc, source.objectId);
    case 'voltage-absent': return `${symbolName(doc, source.vtId)} no volts`;
    case 'interlock-override': return 'key in = defeated';
    case 'test-link': return doc.relays.find((item) => item.id === source.relayId)?.testLinksOpen ? 'links OUT for test' : 'links in';
    case 'intertrip-receive': {
      const relay = doc.relays.find((item) => item.id === source.relayId)?.name ?? source.relayId;
      return resolveSecondary(doc).failedChannels?.includes(source.relayId) ? 'CHANNEL FAIL' : `from ${relay}`;
    }
  }
}

function actionFor(circuit: SecondaryCircuit, source: ContactSource): ElementAction | undefined {
  if (source.kind === 'local-remote') return { kind: 'toggle-local-remote', switchId: source.switchId };
  if (source.kind === 'command') return { kind: 'command', breakerId: circuit.objectId, command: source.command, location: source.location };
  if (source.kind === 'interlock-override') return { kind: 'toggle-override', objectId: source.objectId };
  if (source.kind === 'test-link') return { kind: 'toggle-test-link', relayId: source.relayId };
  if (source.kind === 'intertrip-receive') return { kind: 'toggle-channel', relayId: source.relayId };
  return undefined;
}

function sheetRungs(context: SheetContext, circuit: SecondaryCircuit, evaluation: CircuitEvaluation): SheetRung[] {
  const label = (role: CircuitRole) => deviceLabel(role, context.convention);
  return evaluation.rungs.map((rung, index): SheetRung => {
    let live = evaluation.supplied;
    const elements = rung.contacts.map((contact): SheetElement => {
      const { role, normally } = roleFor(context.doc, contact.source);
      const element: SheetElement = { id: contact.id, role, ...label(role), detail: detailFor(context, contact.source), normally, conducts: contact.conducts, live, action: actionFor(circuit, contact.source) };
      live = live && contact.conducts;
      return element;
    });
    const coil = circuit.rungs[index].coil;
    const coilDetail = coil.kind === 'interlock-permissive' ? symbolName(context.doc, coil.objectId) : undefined;
    return { id: rung.id, objectId: circuit.objectId, elements, coil: { role: coil.kind, ...label(coil.kind), detail: coilDetail, energised: rung.energised }, energised: rung.energised };
  });
}

function sheetCircuit(context: SheetContext, circuit: SecondaryCircuit, evaluation: CircuitEvaluation, rungs: SheetRung[] = sheetRungs(context, circuit, evaluation)): SheetCircuit {
  const label = (role: CircuitRole) => deviceLabel(role, context.convention);
  return {
    id: circuit.id,
    name: circuit.name,
    kind: circuit.kind,
    supervision: circuit.kind === 'trip' ? (evaluation.supplied ? 'healthy' : 'alarm') : undefined,
    supplied: evaluation.supplied,
    deadBecause: evaluation.deadBecause,
    supply: { id: evaluation.supply?.id ?? '', ...label('dc-supply'), detail: evaluation.supply?.name ?? 'No supply', healthy: Boolean(evaluation.supply?.healthy) },
    mcb: { id: evaluation.mcb?.id ?? '', ...label('mcb'), detail: evaluation.mcb?.name ?? 'No MCB', closed: Boolean(evaluation.mcb?.closed) },
    rungs
  };
}

export function buildLadderSheet(doc: DrawingDocument, breakerId: string, tier: LearningTier = 'Apprentice', convention: SecondaryConvention = 'plain'): LadderSheet | undefined {
  const breaker = doc.objects.symbols.find((symbol) => symbol.id === breakerId && symbol.type === 'circuit-breaker');
  if (!breaker) return undefined;
  const model = resolveSecondary(doc);
  const breakerName = breaker.label?.text?.trim() || breaker.id;
  const context: SheetContext = { doc, tier, convention };
  const circuits = (['trip', 'close'] as const).flatMap((kind) => circuitsFor(model, breakerId, kind)).map((circuit) => sheetCircuit(context, circuit, evaluateCircuit(doc, circuit, {}, model)));

  const lr = model.switches.find((item) => item.breakerId === breakerId);
  const notes = circuits.some((circuit) => circuit.rungs.length) && model.circuits.filter((circuit) => circuit.objectId === breakerId).every((circuit) => circuit.generated) ? [GENERIC_SCHEME_NOTE] : [];
  if (circuits.some((circuit) => circuit.deadBecause)) notes.push('A dead circuit cannot operate the breaker — protection included. Breaker fail, where fitted, clears the fault from elsewhere.');
  return { title: `Trip & close · ${breakerName}`, objectId: breakerId, convention, circuits, localRemote: lr ? { id: lr.id, position: lr.position } : undefined, notes };
}

export const INTERLOCK_SCHEME_NOTE = 'Generic interlocking: a disconnector needs the breaker beside it and the earth switches either side open; an earth switch needs every disconnector and breaker bounding its section open, and a dead-line check where a VT measures the section. Each permissive has an override key in parallel.';

/** Every interlock permissive on one sheet: they share the interlocking supply. */
export function buildInterlockSheet(doc: DrawingDocument, graph: TopologyGraph, state: OperationState, tier: LearningTier = 'Apprentice', convention: SecondaryConvention = 'plain'): LadderSheet | undefined {
  const interlocks = resolveInterlocks(doc, graph);
  if (!interlocks.length) return undefined;
  const model = resolveSecondary(doc);
  const context: SheetContext = { doc, tier, convention };
  const evaluations = interlocks.map((circuit) => ({ circuit, evaluation: evaluateInterlock(doc, graph, circuit, state, model) }));
  const rungs = evaluations.flatMap(({ circuit, evaluation }) => sheetRungs(context, circuit, evaluation));
  const first = evaluations[0];
  const merged = sheetCircuit(context, { ...first.circuit, id: 'interlocking', name: 'Interlocking' }, first.evaluation, rungs);
  const notes = interlocks.every((circuit) => circuit.generated) ? [INTERLOCK_SCHEME_NOTE] : ['This drawing carries its own interlocking for some devices. Compare each permissive with what the plant needs.'];
  if (merged.deadBecause) notes.push('With the interlocking supply dead, no permissive can energise: every disconnector and earth switch is held where it is.');
  return { title: 'Interlocking', convention, circuits: [merged], notes };
}

/** Every sheet Protect can show, in order. */
export interface SheetIndexEntry {
  id: string;
  number: string;
  title: string;
  breakerId?: string;
}

export function protectSheetIndex(doc: DrawingDocument): SheetIndexEntry[] {
  const breakers = doc.objects.symbols.filter((symbol) => symbol.type === 'circuit-breaker');
  const fixed: Omit<SheetIndexEntry, 'number'>[] = [
    { id: 'protection-block-diagram', title: 'Protection block diagram' },
    ...(doc.relays.length ? [{ id: 'grading', title: 'Time–current grading' }] : []),
    ...(doc.objects.symbols.some((symbol) => symbol.type === 'disconnector' || symbol.type === 'earth-switch') ? [{ id: 'interlocking', title: 'Interlocking' }] : []),
    ...breakers.map((breaker) => ({
      id: `trip-close:${breaker.id}`,
      title: `${breaker.label?.text?.trim() || breaker.id} trip & close`,
      breakerId: breaker.id
    }))
  ];
  return fixed.map((entry, index) => ({ ...entry, number: `P-${String(index + 1).padStart(2, '0')}` }));
}
