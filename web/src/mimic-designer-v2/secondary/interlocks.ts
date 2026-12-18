import type { ContactSource, DrawingDocument, ElectricalSymbol, Rung, RungContact, SecondaryCircuit, SecondaryModel } from '../drawing/model';
import type { OperationState } from '../topology/operation';
import type { TopologyGraph } from '../topology/types';
import { evaluateCircuit, INTERLOCK_MCB_ID, resolveSecondary, setInterlockOverride, type CircuitEvaluation } from './ladder';

/**
 * Generated interlocking (Phase C).
 *
 * Every disconnector and earth switch gets an interlock permissive: a rung of
 * contacts that must all conduct before the device may move, plus a parallel
 * override rung that conducts only while the interlock is defeated with its key.
 *
 * The generic scheme, read off the topology:
 * - A disconnector may operate only with the breaker beside it open (so it never
 *   makes or breaks load) and the earth switches either side of it open (so it
 *   never connects anything to earth).
 * - An earth switch may operate only with every disconnector and breaker bounding
 *   the section it earths open, and — where a VT measures that section — with
 *   the VT showing it dead.
 *
 * What the scheme does not know about, it does not prevent: a line earth switch
 * on a section with no VT can still be closed onto a line live from the far end,
 * and it arcs. That is the physics, not the interlock, and both are shown honestly.
 */

const switchingTypes = new Set<ElectricalSymbol['type']>(['circuit-breaker', 'disconnector', 'earth-switch']);

interface Section {
  nodeIds: Set<string>;
  hasBusbar: boolean;
  /** Switching devices on the boundary of the section, other than the one asked about. */
  devices: ElectricalSymbol[];
  vts: ElectricalSymbol[];
}

/** The plant reachable from these nodes without passing through a switching device or a transformer. */
function sectionFrom(doc: DrawingDocument, graph: TopologyGraph, startNodes: string[], excludeId: string): Section {
  const symbolById = new Map(doc.objects.symbols.map((symbol) => [symbol.id, symbol]));
  const nodeIds = new Set<string>();
  let hasBusbar = false;
  const queue = [...startNodes];
  while (queue.length) {
    const node = queue.shift()!;
    if (nodeIds.has(node)) continue;
    nodeIds.add(node);
    for (const branch of graph.branches) {
      if (branch.fromNodeId !== node && branch.toNodeId !== node) continue;
      const symbol = branch.objectId ? symbolById.get(branch.objectId) : undefined;
      if (symbol && (switchingTypes.has(symbol.type) || symbol.type === 'transformer')) continue;
      if (branch.kind === 'busbar') hasBusbar = true;
      const other = branch.fromNodeId === node ? branch.toNodeId : branch.fromNodeId;
      if (!nodeIds.has(other)) queue.push(other);
    }
  }
  const touching = new Map<string, ElectricalSymbol>();
  for (const terminal of graph.terminals) {
    if (terminal.parentObjectId === excludeId || !terminal.connectedNodeIds.some((id) => nodeIds.has(id))) continue;
    const symbol = symbolById.get(terminal.parentObjectId);
    if (symbol) touching.set(symbol.id, symbol);
  }
  const all = [...touching.values()];
  return { nodeIds, hasBusbar, devices: all.filter((symbol) => switchingTypes.has(symbol.type)), vts: all.filter((symbol) => symbol.type === 'vt') };
}

function sectionsOf(doc: DrawingDocument, graph: TopologyGraph, symbolId: string): Section[] {
  return graph.terminals
    .filter((terminal) => terminal.parentObjectId === symbolId && terminal.connectedNodeIds.length)
    .map((terminal) => sectionFrom(doc, graph, terminal.connectedNodeIds, symbolId));
}

const name = (symbol: ElectricalSymbol) => symbol.label?.text?.trim() || symbol.id;

function generatedInterlock(doc: DrawingDocument, graph: TopologyGraph, device: ElectricalSymbol): SecondaryCircuit {
  const sections = sectionsOf(doc, graph, device.id);
  const sources = new Map<string, ContactSource>();
  const open = (symbol: ElectricalSymbol) => sources.set(`aux:${symbol.id}`, { kind: 'plant-aux', objectId: symbol.id, contact: 'b' });
  if (device.type === 'disconnector') {
    for (const section of sections) {
      // The bay's breaker, never a busbar coupler reached across a busbar.
      if (!section.hasBusbar) section.devices.filter((symbol) => symbol.type === 'circuit-breaker').forEach(open);
      section.devices.filter((symbol) => symbol.type === 'earth-switch').forEach(open);
    }
  } else {
    for (const section of sections) {
      section.devices.filter((symbol) => symbol.type === 'disconnector' || symbol.type === 'circuit-breaker').forEach(open);
      const vt = section.vts[0];
      if (vt) sources.set(`vt:${vt.id}`, { kind: 'voltage-absent', vtId: vt.id });
    }
  }
  const main: Rung = {
    id: `${device.id}-interlock-main`,
    contacts: [...sources.entries()].map(([key, source]): RungContact => ({ id: `${device.id}-il-${key.replace(':', '-')}`, source })),
    coil: { kind: 'interlock-permissive', objectId: device.id }
  };
  const override: Rung = {
    id: `${device.id}-interlock-override`,
    contacts: [{ id: `${device.id}-il-override`, source: { kind: 'interlock-override', objectId: device.id } }],
    coil: { kind: 'interlock-permissive', objectId: device.id }
  };
  return { id: `${device.id}-interlock`, name: `${name(device)} interlock`, kind: 'interlock', objectId: device.id, mcbId: INTERLOCK_MCB_ID, rungs: [main, override], generated: true };
}

/**
 * Interlock circuits for every disconnector and earth switch. A custom interlock
 * stored on the document replaces the generated one for its device — which is
 * how a lesson ships with a deliberately wrong scheme.
 */
export function resolveInterlocks(doc: DrawingDocument, graph: TopologyGraph): SecondaryCircuit[] {
  const custom = new Map((doc.secondary?.circuits ?? []).filter((circuit) => circuit.kind === 'interlock' && !circuit.generated).map((circuit) => [circuit.objectId, circuit]));
  return doc.objects.symbols
    .filter((symbol) => symbol.type === 'disconnector' || symbol.type === 'earth-switch')
    .map((symbol) => custom.get(symbol.id) ?? generatedInterlock(doc, graph, symbol));
}

/** Symbols with a live terminal, for dead-line checks. */
export function liveSymbolIds(graph: TopologyGraph, state: OperationState): Set<string> {
  const live = new Set<string>();
  for (const terminal of graph.terminals) {
    if (terminal.connectedNodeIds.some((id) => state.liveNodeIds.has(id))) live.add(terminal.parentObjectId);
  }
  return live;
}

export function evaluateInterlock(doc: DrawingDocument, graph: TopologyGraph, circuit: SecondaryCircuit, state: OperationState, model: SecondaryModel = resolveSecondary(doc)): CircuitEvaluation {
  return evaluateCircuit(doc, circuit, { liveObjectIds: liveSymbolIds(graph, state) }, model);
}

export interface InterlockRefusal {
  reason: string;
  circuitId: string;
  /** The contacts holding the permissive rung open. */
  contactIds: string[];
}

function blockingReason(doc: DrawingDocument, source: ContactSource): string {
  const symbolName = (id: string) => {
    const symbol = doc.objects.symbols.find((item) => item.id === id);
    return symbol ? name(symbol) : id;
  };
  switch (source.kind) {
    case 'plant-aux': return `${symbolName(source.objectId)} is ${source.contact === 'b' ? 'closed' : 'open'}`;
    case 'voltage-absent': return `${symbolName(source.vtId)} shows voltage`;
    case 'lockout': return `${symbolName(source.objectId)} is locked out`;
    case 'interlock-override': return 'override key not inserted';
    default: return `${source.kind} contact open`;
  }
}

/** Why the interlock refuses to let this device move, or undefined if it permits it. */
export function interlockRefusal(doc: DrawingDocument, graph: TopologyGraph, symbolId: string, state: OperationState): InterlockRefusal | undefined {
  const device = doc.objects.symbols.find((symbol) => symbol.id === symbolId);
  if (!device || (device.type !== 'disconnector' && device.type !== 'earth-switch')) return undefined;
  const circuit = resolveInterlocks(doc, graph).find((item) => item.objectId === symbolId);
  if (!circuit) return undefined;
  const model = resolveSecondary(doc);
  const evaluation = evaluateInterlock(doc, graph, circuit, state, model);
  if (evaluation.coilEnergised) return undefined;
  const label = `${name(device)} interlocked`;
  if (evaluation.deadBecause === 'supply') return { reason: `${label}: ${evaluation.supply?.name ?? 'DC supply'} lost`, circuitId: circuit.id, contactIds: [] };
  if (evaluation.deadBecause === 'mcb') return { reason: `${label}: ${evaluation.mcb?.name ?? 'interlocking MCB'} is open`, circuitId: circuit.id, contactIds: [] };
  // Name every open contact on the permissive rungs, not just the first.
  const blocking = evaluation.rungs
    .filter((rung) => !rung.contacts.some((contact) => contact.source.kind === 'interlock-override'))
    .flatMap((rung) => rung.contacts.filter((contact) => !contact.conducts));
  const reasons = blocking.map((contact) => blockingReason(doc, contact.source));
  return { reason: `${label}: ${reasons.join('; ') || 'permissive not made'}`, circuitId: circuit.id, contactIds: blocking.map((contact) => contact.id) };
}

/**
 * Defeat or restore a device's interlock with its override key. Defeating is
 * always logged as an alarm, so a scenario can grade it.
 */
export function defeatInterlock(doc: DrawingDocument, objectId: string, defeated: boolean): DrawingDocument {
  const device = doc.objects.symbols.find((symbol) => symbol.id === objectId);
  const label = device ? name(device) : objectId;
  const next = setInterlockOverride(doc, objectId, defeated);
  const message = defeated ? `Interlock defeated on ${label}: override key inserted` : `Interlock restored on ${label}: override key removed`;
  return {
    ...next,
    operationEvents: [...next.operationEvents, { id: `event-${Date.now()}-${Math.floor(Math.random() * 9999)}`, timestamp: new Date().toISOString(), message, targetObjectId: objectId, reason: message, severity: defeated ? 'alarm' : 'operation', source: 'interlock' }]
  };
}

/** The learner reports a permissive as wrong for the plant it guards. Graded by 'identify-faulty-interlock'. */
export function reportFaultyInterlock(doc: DrawingDocument, objectId: string): DrawingDocument {
  const device = doc.objects.symbols.find((symbol) => symbol.id === objectId);
  const message = `Interlock reported faulty on ${device ? name(device) : objectId}`;
  return {
    ...doc,
    operationEvents: [...doc.operationEvents, { id: `event-${Date.now()}-${Math.floor(Math.random() * 9999)}`, timestamp: new Date().toISOString(), message, targetObjectId: objectId, severity: 'scenario', source: 'interlock-report' }]
  };
}
