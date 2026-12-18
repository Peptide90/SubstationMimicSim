import type { DrawingDocument, ElectricalSymbol, FaultMetadata, Phase } from '../drawing/model';
import { branchAllowsTraversal } from '../topology/operation';
import type { ElectricalBranch, TopologyGraph } from '../topology/types';
import { actsAsPowerSource } from './powerRoles';

/**
 * Fault current, as a deliberately simple teaching model (decision 5.4: may
 * simplify, must not lie — and say where it simplifies).
 *
 * - Per unit on a 100 MVA base, so current steps correctly through transformers.
 * - Each source is a voltage of 1 pu behind its own impedance, set by its fault
 *   level. Each source's contribution is found independently along its
 *   lowest-impedance closed path to the fault, and contributions are added.
 *   That ignores how sources share paths in a meshed network.
 * - Positive, negative and zero sequence impedances are taken as equal, so a
 *   solid earth fault draws the same current as a three-phase fault and a
 *   phase-to-phase fault √3/2 of it. Fault resistance is added in series.
 * - Load current is ignored while a fault is on: the fault dominates.
 */

export const BASE_MVA = 100;
export const FAULT_MODEL_NOTE = 'Teaching approximation: per-unit fault current from source fault levels and plant impedances; sources add independently; sequence impedances taken as equal.';

const EARTH_FAULT_TYPES = new Set(['phase-to-earth', 'A-E', 'B-E', 'C-E', 'A-B-C-E', 'high-impedance', 'persistent', 'transient']);
const PHASE_PHASE_TYPES = new Set(['phase-to-phase', 'A-B', 'B-C', 'C-A']);
const NO_CURRENT_TYPES = new Set(['open-circuit', 'hot-joint']);
/** A high-impedance fault with no resistance entered: a fallen conductor on dry ground. */
const HIGH_IMPEDANCE_DEFAULT_OHMS = 150;

export interface FaultContribution {
  sourceId: string;
  /** Current from this source, per unit. */
  currentPu: number;
  /** Branches the contribution flows through, source to fault. */
  branchIds: string[];
  objectIds: string[];
}

export interface FaultCurrentResult {
  faultId: string;
  /** Total fault current at the fault, amps at the fault's voltage. */
  currentA: number;
  voltageKv: number;
  phases: Phase[];
  earth: boolean;
  contributions: FaultContribution[];
  /** Why there is no current, when there is none. */
  noCurrentReason?: string;
}

export interface ObjectFaultCurrent {
  /** Fault current per phase through the object, amps at the object's voltage. */
  phases: Partial<Record<Phase, number>>;
  /** Residual (earth) current through the object, amps. */
  residualA: number;
  faultIds: string[];
}

export interface FaultLevelState {
  faults: FaultCurrentResult[];
  objects: Map<string, ObjectFaultCurrent>;
}

export const EMPTY_FAULT_LEVEL: FaultLevelState = { faults: [], objects: new Map() };

export function defaultFaultLevelMva(voltageKv: number): number {
  if (voltageKv >= 400) return 20000;
  if (voltageKv >= 275) return 15000;
  if (voltageKv >= 132) return 3500;
  if (voltageKv >= 66) return 2000;
  if (voltageKv >= 33) return 1000;
  if (voltageKv >= 11) return 250;
  return 30;
}

export const baseCurrentA = (voltageKv: number) => (BASE_MVA * 1e6) / (Math.sqrt(3) * voltageKv * 1e3);
const baseImpedanceOhms = (voltageKv: number) => (voltageKv ** 2) / BASE_MVA;

export function isEarthFault(fault: FaultMetadata): boolean {
  return EARTH_FAULT_TYPES.has(fault.type);
}

export function sourceFaultLevelMva(symbol: ElectricalSymbol): number {
  return symbol.engineering?.faultLevelMva ?? defaultFaultLevelMva(symbol.voltageLevelKv ?? 132);
}

/** Impedance of one object, per unit on the 100 MVA base. */
export function objectImpedancePu(doc: DrawingDocument, objectId: string | undefined): number {
  if (!objectId) return 0;
  const symbol = doc.objects.symbols.find((item) => item.id === objectId);
  if (symbol?.type === 'transformer') {
    const rating = symbol.engineering?.ratingMva ?? 60;
    const percent = symbol.engineering?.impedancePercent ?? 12;
    return (percent / 100) * (BASE_MVA / rating);
  }
  const object = doc.objects.conductors.find((item) => item.id === objectId) ?? doc.objects.busbars.find((item) => item.id === objectId);
  const flow = object?.powerFlow;
  if (!object || !flow) return 0;
  const ohms = flow.impedanceOhms ?? (flow.resistanceOhms !== undefined || flow.reactanceOhms !== undefined ? Math.hypot(flow.resistanceOhms ?? 0, flow.reactanceOhms ?? 0) : 0);
  return ohms / baseImpedanceOhms(object.voltageLevelKv ?? 132);
}

export function objectVoltageKv(doc: DrawingDocument, objectId: string | undefined): number {
  if (!objectId) return 132;
  return doc.objects.symbols.find((item) => item.id === objectId)?.voltageLevelKv
    ?? doc.objects.conductors.find((item) => item.id === objectId)?.voltageLevelKv
    ?? doc.objects.busbars.find((item) => item.id === objectId)?.voltageLevelKv
    ?? 132;
}

/** Fault current for every active fault, and the fault current each object carries. */
export function deriveFaultCurrents(doc: DrawingDocument, graph: TopologyGraph): FaultLevelState {
  const active = doc.faults.filter((fault) => fault.active);
  if (!active.length) return EMPTY_FAULT_LEVEL;
  const symbolById = new Map(doc.objects.symbols.map((symbol) => [symbol.id, symbol]));
  const impedanceCache = new Map<string, number>();
  const impedance = (objectId?: string) => {
    if (!objectId) return 0;
    if (!impedanceCache.has(objectId)) impedanceCache.set(objectId, objectImpedancePu(doc, objectId));
    return impedanceCache.get(objectId)!;
  };
  const sources = doc.objects.symbols.filter((symbol) => actsAsPowerSource(symbol) && symbol.operation?.sourceOn !== false);
  const objects = new Map<string, ObjectFaultCurrent>();

  const faults = active.map((fault): FaultCurrentResult => {
    const phases = fault.phases.length ? fault.phases : ['A', 'B', 'C'] as Phase[];
    const earth = isEarthFault(fault);
    const voltageKv = objectVoltageKv(doc, fault.targetObjectId);
    const base = { faultId: fault.id, voltageKv, phases, earth };
    if (NO_CURRENT_TYPES.has(fault.type)) return { ...base, currentA: 0, contributions: [], noCurrentReason: 'This kind of fault does not draw fault current.' };
    const targets = faultNodes(graph, fault, phases[0]);
    if (!targets.size) return { ...base, currentA: 0, contributions: [], noCurrentReason: 'The fault is not on any connected plant.' };
    const resistanceOhms = fault.resistanceOhms ?? (fault.type === 'high-impedance' ? HIGH_IMPEDANCE_DEFAULT_OHMS : 0);
    const faultPu = resistanceOhms / baseImpedanceOhms(voltageKv);
    const typeFactor = PHASE_PHASE_TYPES.has(fault.type) ? Math.sqrt(3) / 2 : 1;

    const contributions = sources.flatMap((source): FaultContribution[] => {
      const path = cheapestPath(graph, symbolById, source.id, targets, phases[0], impedance);
      if (!path) return [];
      const sourcePu = BASE_MVA / sourceFaultLevelMva(source);
      const currentPu = typeFactor / (sourcePu + path.impedancePu + faultPu);
      // The faulted object carries the current too, as far as the fault on it.
      const objectIds = [...new Set([...path.branches.map((branch) => branch.objectId), fault.targetObjectId].filter(Boolean) as string[])];
      return [{ sourceId: source.id, currentPu, branchIds: path.branches.map((branch) => branch.id), objectIds }];
    });
    const totalPu = contributions.reduce((sum, item) => sum + item.currentPu, 0);
    contributions.forEach((contribution) => contribution.objectIds.forEach((objectId) => {
      const amps = contribution.currentPu * baseCurrentA(objectVoltageKv(doc, objectId));
      const entry = objects.get(objectId) ?? { phases: {}, residualA: 0, faultIds: [] };
      phases.forEach((phase) => { entry.phases[phase] = (entry.phases[phase] ?? 0) + amps; });
      if (earth) entry.residualA += amps;
      if (!entry.faultIds.includes(fault.id)) entry.faultIds.push(fault.id);
      objects.set(objectId, entry);
    }));
    return {
      ...base,
      currentA: totalPu * baseCurrentA(voltageKv),
      contributions,
      noCurrentReason: contributions.length ? undefined : 'No source reaches the fault: it is dead.'
    };
  });
  return { faults, objects };
}

function faultNodes(graph: TopologyGraph, fault: FaultMetadata, phase: Phase): Set<string> {
  if (fault.targetTopologyNodeId) return new Set([fault.targetTopologyNodeId]);
  const onPhase = (branch: ElectricalBranch) => (branch.phase ? branch.phase === phase : branch.phases.includes(phase));
  if (fault.targetTopologyBranchId) {
    const branch = graph.branches.find((item) => item.id === fault.targetTopologyBranchId);
    return new Set(branch ? [branch.fromNodeId, branch.toNodeId] : []);
  }
  if (!fault.targetObjectId) return new Set();
  const branches = graph.branches.filter((branch) => branch.objectId === fault.targetObjectId && onPhase(branch));
  if (branches.length) return new Set(branches.flatMap((branch) => [branch.fromNodeId, branch.toNodeId]));
  // A symbol with no internal branch (a VT, an earth switch): its terminals' nodes.
  const device = graph.devices.find((item) => item.symbolId === fault.targetObjectId);
  return new Set((device?.terminalIds ?? []).flatMap((terminalId) => graph.terminals.find((terminal) => terminal.id === terminalId)?.connectedNodeIds ?? []));
}

/** Dijkstra from a source's nodes over closed plant to any fault node, weighted by impedance. */
function cheapestPath(graph: TopologyGraph, symbolById: Map<string, ElectricalSymbol>, sourceId: string, targets: Set<string>, phase: Phase, impedance: (objectId?: string) => number) {
  const device = graph.devices.find((item) => item.symbolId === sourceId);
  const roots = (device?.terminalIds ?? []).flatMap((terminalId) => graph.terminals.find((terminal) => terminal.id === terminalId)?.connectedNodeIds ?? []);
  if (!roots.length) return undefined;
  const usable = graph.branches.filter((branch) => (branch.phase ? branch.phase === phase : branch.phases.includes(phase)) && branchAllowsTraversal(symbolById, branch.objectId, phase));
  const adjacency = new Map<string, ElectricalBranch[]>();
  usable.forEach((branch) => {
    adjacency.set(branch.fromNodeId, [...(adjacency.get(branch.fromNodeId) ?? []), branch]);
    adjacency.set(branch.toNodeId, [...(adjacency.get(branch.toNodeId) ?? []), branch]);
  });
  const distance = new Map<string, number>(roots.map((root) => [root, 0]));
  const via = new Map<string, ElectricalBranch>();
  const done = new Set<string>();
  // Plant objects are split into several branches; count each object's impedance once on a path by charging it on entry.
  while (true) {
    let current: string | undefined;
    let best = Infinity;
    distance.forEach((value, node) => { if (!done.has(node) && value < best) { best = value; current = node; } });
    if (current === undefined) return undefined;
    if (targets.has(current)) {
      const branches: ElectricalBranch[] = [];
      let node = current;
      while (via.has(node)) {
        const branch = via.get(node)!;
        branches.unshift(branch);
        node = branch.fromNodeId === node ? branch.toNodeId : branch.fromNodeId;
      }
      const objectIds = [...new Set(branches.map((branch) => branch.objectId).filter(Boolean) as string[])];
      return { branches, impedancePu: objectIds.reduce((sum, objectId) => sum + impedance(objectId), 0) };
    }
    done.add(current);
    const arrivedBy = via.get(current)?.objectId;
    for (const branch of adjacency.get(current) ?? []) {
      const next = branch.fromNodeId === current ? branch.toNodeId : branch.fromNodeId;
      if (done.has(next)) continue;
      const cost = best + (branch.objectId && branch.objectId === arrivedBy ? 0 : impedance(branch.objectId)) + 1e-9;
      if (cost < (distance.get(next) ?? Infinity)) {
        distance.set(next, cost);
        via.set(next, branch);
      }
    }
  }
}

export function formatAmps(amps: number): string {
  if (amps >= 1000) return `${(amps / 1000).toFixed(amps >= 10000 ? 1 : 2)} kA`;
  return `${Math.round(amps)} A`;
}
