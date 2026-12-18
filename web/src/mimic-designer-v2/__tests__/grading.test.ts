import { describe, expect, it } from 'vitest';
import type { DrawingDocument } from '../drawing/model';
import { addFault, createFault } from '../faults/faults';
import { analyseGrading, updateRelayFunction } from '../protection/grading';
import { builtInScenarioPackages } from '../scenarios/builtInScenarios';
import { Play } from './helpers/play';
import { migrateDrawingDocument } from '../schema/documentSchema';
import { deriveSimulationState } from '../simulation/powerFlow';
import { applyRelayProtectionStep } from '../simulation/protection';
import { templateLibrary } from '../templates';
import { buildGraph } from '../topology/graph';
import { deriveOperationState } from '../topology/operation';

const example = (): DrawingDocument => migrateDrawingDocument(templateLibrary.find((t) => t.id === 'example-graded-feeders')!.create())!;
const derive = (doc: DrawingDocument) => {
  const graph = buildGraph(doc);
  return deriveSimulationState(doc, graph, deriveOperationState(doc, graph));
};
const state = (doc: DrawingDocument, id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.operation?.switchState;
const lineEnd = { objectId: 'ex-gr-remote-bus', type: 'A-B-C' as const };

describe('grading analysis', () => {
  it('orders the relays from the fault back to the source, with times from their curves', () => {
    const analysis = analyseGrading(example(), lineEnd)!;
    expect(analysis.relays.map((item) => item.relay.id)).toEqual(['ex-gr-fdr-relay', 'ex-gr-inc-relay']);
    // 1000 MVA source (0.1 pu) + 3 Ω line on 10.89 Ω base: 2.67 pu at 33 kV, about 4.67 kA.
    expect(analysis.faultCurrentA).toBeGreaterThan(4500);
    expect(analysis.faultCurrentA).toBeLessThan(4800);
    const [feeder, incomer] = analysis.relays;
    expect(feeder.timing!.operatingTimeMs!).toBeLessThan(incomer.timing!.operatingTimeMs!);
  });

  it('flags a margin under 0.3 s, and passes once the incomer is slowed', () => {
    const poor = analyseGrading(example(), lineEnd)!;
    expect(poor.pairs[0].ok).toBe(false);
    expect(poor.pairs[0].problem).toMatch(/Margin/);
    expect(poor.discriminates).toBe(false);
    const regraded = updateRelayFunction(example(), 'ex-gr-inc-relay', 'ex-gr-inc-relay-fn-51', { tms: 0.25 });
    const good = analyseGrading(regraded, lineEnd)!;
    expect(good.pairs[0].ok).toBe(true);
    expect(good.pairs[0].marginMs!).toBeGreaterThanOrEqual(300);
    expect(good.discriminates).toBe(true);
  });

  it('reports lost discrimination when the incomer is faster than the feeder', () => {
    const wrong = updateRelayFunction(example(), 'ex-gr-fdr-relay', 'ex-gr-fdr-relay-fn-51', { tms: 0.5 });
    const analysis = analyseGrading(wrong, lineEnd)!;
    expect(analysis.firstToOperate?.relay.id).toBe('ex-gr-inc-relay');
    expect(analysis.pairs[0].problem).toMatch(/before/);
  });

  it('leaves the feeder relay out for a busbar fault, which only the incomer sees', () => {
    const analysis = analyseGrading(example(), { objectId: 'ex-gr-bus', type: 'A-B-C' })!;
    expect(analysis.relays.map((item) => item.relay.id)).toEqual(['ex-gr-inc-relay']);
  });

  it('studies a fault without changing the drawing', () => {
    const doc = example();
    analyseGrading(doc, lineEnd);
    expect(doc.faults).toHaveLength(0);
  });

  it('trips the breaker the analysis says operates first, when the fault is real', () => {
    const doc = addFault(example(), { ...createFault('ex-gr-remote-bus', 'A-B-C'), resistanceOhms: 0 });
    const first = analyseGrading(doc)!.firstToOperate!;
    let next = applyRelayProtectionStep(doc, derive(doc), 0).doc;
    next = applyRelayProtectionStep(next, derive(next), first.timing!.operatingTimeMs! + 1).doc;
    expect(state(next, 'ex-gr-fdr-cb')).toBe('open');
    expect(state(next, 'ex-gr-inc-cb')).toBe('closed');
  });
});

describe('lesson: grade the incomer', () => {
  const lesson = () => new Play(builtInScenarioPackages.find((pkg) => pkg.title === 'Grade the incomer')!);
  const tms = (game: Play, relayId: string, element: '51' | '51n', value: number) => {
    game.doc = updateRelayFunction(game.doc, relayId, `${relayId}-fn-${element}`, { tms: value });
    game.evaluate();
    return game.result;
  };

  it('starts badly graded', () => {
    const game = lesson();
    game.evaluate();
    const result = game.result;
    expect(result.success).toBeFalsy();
    expect(result.objectives.find((objective) => objective.id === 'grade-phase')?.completed).toBe(false);
    expect(result.objectives.find((objective) => objective.id === 'busbar-phase')?.completed).toBe(true);
  });

  it('is passed by slowing the incomer enough to grade, but not so much that busbar faults clear slowly', () => {
    const game = lesson();
    tms(game, 'ex-gr-inc-relay', '51', 0.2);
    const result = tms(game, 'ex-gr-inc-relay', '51n', 0.3);
    expect(result.objectives.every((objective) => objective.completed)).toBe(true);
    expect(result.success).toBe(true);
  });

  it('is not passed by making the incomer so slow that a busbar fault takes over a second', () => {
    const game = lesson();
    tms(game, 'ex-gr-inc-relay', '51', 0.6);
    const result = tms(game, 'ex-gr-inc-relay', '51n', 0.3);
    expect(result.objectives.find((objective) => objective.id === 'grade-phase')?.completed).toBe(true);
    expect(result.objectives.find((objective) => objective.id === 'busbar-phase')?.completed).toBe(false);
    expect(result.success).toBeFalsy();
  });
});
