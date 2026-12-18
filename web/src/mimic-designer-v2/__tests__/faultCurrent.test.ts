import { describe, expect, it } from 'vitest';
import type { DrawingDocument, FaultType, RelayFunction } from '../drawing/model';
import { addFault, createFault } from '../faults/faults';
import { operatingTimeMs, parseCtRatio, toSecondary } from '../protection/curves';
import { migrateDrawingDocument } from '../schema/documentSchema';
import { baseCurrentA, deriveFaultCurrents } from '../simulation/faultLevel';
import { deriveSimulationState } from '../simulation/powerFlow';
import { applyRelayProtectionStep } from '../simulation/protection';
import { templateLibrary } from '../templates';
import { buildGraph } from '../topology/graph';
import { deriveOperationState } from '../topology/operation';

const example = (id: string): DrawingDocument => migrateDrawingDocument(templateLibrary.find((t) => t.id === id)!.create())!;
const derive = (doc: DrawingDocument) => {
  const graph = buildGraph(doc);
  return deriveSimulationState(doc, graph, deriveOperationState(doc, graph));
};
const faultLevel = (doc: DrawingDocument) => deriveFaultCurrents(doc, buildGraph(doc));
const withFault = (doc: DrawingDocument, objectId: string, type: FaultType, resistanceOhms?: number) => {
  const fault = { ...createFault(objectId, type), ...(resistanceOhms !== undefined ? { resistanceOhms } : {}) };
  return addFault(doc, fault);
};
const state = (doc: DrawingDocument, id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.operation?.switchState;

describe('fault current', () => {
  // A 132 kV source with the default 3500 MVA fault level and no plant impedance: I = S / (√3 V).
  const solid132 = (3500e6 / (Math.sqrt(3) * 132e3));

  it('draws the source fault level at a solid three-phase fault next to it', () => {
    const doc = withFault(example('example-overcurrent-trip'), 'ex-overcurrent-ds1-cb', 'three-phase', 0);
    const [result] = faultLevel(doc).faults;
    expect(result.currentA).toBeCloseTo(solid132, -1);
    expect(result.earth).toBe(false);
  });

  it('flows through the plant between the source and the fault, and not beyond it', () => {
    const doc = withFault(example('example-overcurrent-trip'), 'ex-overcurrent-ds1-cb', 'three-phase', 0);
    const objects = faultLevel(doc).objects;
    expect(objects.get('ex-overcurrent-ds1')?.phases.A).toBeGreaterThan(10000);
    expect(objects.has('ex-overcurrent-ct')).toBe(false);
    expect(objects.get('ex-overcurrent-ds1')?.residualA).toBe(0);
  });

  it('gives a solid earth fault residual current, and a phase-to-phase fault √3/2 of the three-phase current', () => {
    const base = example('example-overcurrent-trip');
    const earth = faultLevel(withFault(base, 'ex-overcurrent-ct-ds2', 'A-E', 0));
    expect(earth.faults[0].currentA).toBeCloseTo(solid132, -1);
    expect(earth.objects.get('ex-overcurrent-ct')?.residualA).toBeCloseTo(solid132, -1);
    expect(earth.objects.get('ex-overcurrent-ct')?.phases.B).toBeUndefined();
    const phaseToPhase = faultLevel(withFault(base, 'ex-overcurrent-ct-ds2', 'A-B', 0));
    expect(phaseToPhase.faults[0].currentA).toBeCloseTo(solid132 * Math.sqrt(3) / 2, -1);
    expect(phaseToPhase.objects.get('ex-overcurrent-ct')?.residualA).toBe(0);
  });

  it('limits a high-impedance fault to a current an overcurrent relay can miss', () => {
    const result = faultLevel(withFault(example('example-overcurrent-trip'), 'ex-overcurrent-ct-ds2', 'high-impedance')).faults[0];
    expect(result.currentA).toBeGreaterThan(100);
    expect(result.currentA).toBeLessThan(600);
  });

  it('steps through a transformer by its impedance and ratio', () => {
    const doc = withFault(example('example-transformer-lv-busbar'), 'ex-tx-lv-bus', 'three-phase', 0);
    const { faults, objects } = faultLevel(doc);
    // Source 100/3500 pu, transformer 12 % on 60 MVA = 0.2 pu.
    const pu = 1 / (100 / 3500 + 0.2);
    expect(faults[0].currentA).toBeCloseTo(pu * baseCurrentA(33), -1);
    expect(objects.get('ex-tx-cb')?.phases.A).toBeCloseTo(pu * baseCurrentA(132), -1);
  });

  it('draws nothing from a fault on dead plant, and stops when the breaker opens', () => {
    const doc = withFault(example('example-overcurrent-trip'), 'ex-overcurrent-ct-ds2', 'three-phase', 0);
    const opened = { ...doc, objects: { ...doc.objects, symbols: doc.objects.symbols.map((symbol) => symbol.id === 'ex-overcurrent-cb' ? { ...symbol, operation: { ...symbol.operation, switchState: 'open' as const } } : symbol) } };
    const result = faultLevel(opened).faults[0];
    expect(result.currentA).toBe(0);
    expect(result.noCurrentReason).toMatch(/dead/);
  });

  it('lets an overcurrent relay trip on a fault, which load current alone never does', () => {
    const base = example('example-overcurrent-trip');
    const healthy = applyRelayProtectionStep(base, derive(base), 0).doc;
    expect(healthy.relays[0].state).toBe('idle');
    const faulted = withFault(base, 'ex-overcurrent-ct-ds2', 'A-B-C', 0);
    let next = applyRelayProtectionStep(faulted, derive(faulted), 0).doc;
    expect(next.relays[0].state).toBe('picked-up');
    next = applyRelayProtectionStep(next, derive(next), 1000).doc;
    expect(state(next, 'ex-overcurrent-cb')).toBe('open');
    // With the breaker open the fault is dead, and the relay resets.
    next = applyRelayProtectionStep(next, derive(next), 1100).doc;
    expect(next.relays[0].state).toBe('idle');
  });

  it('times an earth fault relay on residual current, so balanced load never picks it up', () => {
    const base = example('example-earth-fault-trip');
    const sim = derive(base);
    expect([...sim.objectSummaries.values()].every((summary) => summary.residualA === 0)).toBe(true);
    expect(applyRelayProtectionStep(base, sim, 0).doc.relays[0].state).toBe('idle');
  });
});

describe('time–current curves', () => {
  const fn = (patch: Partial<RelayFunction>): RelayFunction => ({ id: 'f', type: 'overcurrent', enabled: true, timeDelayMs: 500, instantaneous: false, phases: ['A'], logic: 'any-phase', state: 'inactive', ...patch });

  it('follows the IEC standard inverse formula', () => {
    // t = TMS × 0.14 / (M^0.02 − 1); at 10× and TMS 0.1 that is 0.297 s.
    expect(operatingTimeMs(fn({ curve: 'IEC-SI', tms: 0.1 }), 5000, 500)).toBe(297);
    expect(operatingTimeMs(fn({ curve: 'IEC-VI', tms: 0.1 }), 5000, 500)).toBe(150);
    expect(operatingTimeMs(fn({ curve: 'IEC-EI', tms: 0.1 }), 5000, 500)).toBe(81);
  });

  it('does not operate below setting, and flattens beyond 20× setting', () => {
    expect(operatingTimeMs(fn({ curve: 'IEC-SI' }), 400, 500)).toBeUndefined();
    expect(operatingTimeMs(fn({ curve: 'IEC-SI' }), 20000, 500)).toBe(operatingTimeMs(fn({ curve: 'IEC-SI' }), 10000, 500));
  });

  it('keeps definite time and instantaneous elements', () => {
    expect(operatingTimeMs(fn({}), 600, 500)).toBe(500);
    expect(operatingTimeMs(fn({ instantaneous: true }), 600, 500)).toBe(40);
  });

  it('converts through a CT ratio', () => {
    expect(parseCtRatio('600/1')).toEqual({ primary: 600, secondary: 1 });
    expect(toSecondary(3000, '600/1')).toBe(5);
    expect(toSecondary(3000, '1200/5')).toBe(12.5);
    expect(parseCtRatio('nonsense')).toBeUndefined();
  });
});
