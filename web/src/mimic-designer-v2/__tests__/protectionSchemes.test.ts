import { describe, expect, it } from 'vitest';
import type { DrawingDocument } from '../drawing/model';
import { addFault, createFault } from '../faults/faults';
import { analyseGrading } from '../protection/grading';
import { migrateDrawingDocument } from '../schema/documentSchema';
import { startInjection, stopInjection, toggleChannel, toggleTestLinks } from '../secondary/commissioning';
import { circuitsFor, resolveSecondary } from '../secondary/ladder';
import { buildLadderSheet } from '../secondary/ladderSheet';
import { standingConditions } from '../secondary/supervision';
import { deriveSimulationState } from '../simulation/powerFlow';
import { stepProtection } from '../simulation/protection';
import { templateLibrary } from '../templates';
import { builtInScenarioPackages } from '../scenarios/builtInScenarios';
import { Play } from './helpers/play';
import { buildGraph } from '../topology/graph';
import { deriveOperationState, operateDevice } from '../topology/operation';

const example = (id: string): DrawingDocument => migrateDrawingDocument(templateLibrary.find((t) => t.id === id)!.create())!;
const derive = (doc: DrawingDocument) => {
  const graph = buildGraph(doc);
  return deriveSimulationState(doc, graph, deriveOperationState(doc, graph));
};
const step = (doc: DrawingDocument, now: number) => stepProtection(doc, derive(doc), now);
const run = (doc: DrawingDocument, from: number, to: number, every = 50) => {
  let next = doc;
  for (let now = from; now <= to; now += every) next = step(next, now);
  return next;
};
const symbol = (doc: DrawingDocument, id: string) => doc.objects.symbols.find((item) => item.id === id)!;
const faulted = (doc: DrawingDocument, objectId: string, type: 'A-B-C' | 'A-E' = 'A-B-C') => addFault(doc, { ...createFault(objectId, type), resistanceOhms: 0 });

describe('intertrip and lockout', () => {
  const transformerFault = () => faulted(example('example-transformer-intertrip'), 'ex-it-tx');

  it('draws an intertrip receive contact on the remote breaker trip circuit, and a test link with each local trip', () => {
    const doc = example('example-transformer-intertrip');
    const model = resolveSecondary(doc);
    const remote = circuitsFor(model, 'ex-it-hv-cb', 'trip')[0].rungs.flatMap((rung) => rung.contacts.map((contact) => contact.source.kind));
    expect(remote).toContain('intertrip-receive');
    const local = circuitsFor(model, 'ex-it-lv-cb', 'trip')[0].rungs[0].contacts.map((contact) => contact.source.kind);
    expect(local).toEqual(['relay-trip', 'test-link', 'plant-aux']);
  });

  it('trips the local breaker with lockout and the remote breaker by intertrip, clearing the fault', () => {
    const next = run(transformerFault(), 0, 200);
    expect(symbol(next, 'ex-it-lv-cb').operation).toMatchObject({ switchState: 'open', lockout: true });
    expect(symbol(next, 'ex-it-hv-cb').operation?.switchState).toBe('open');
    expect(derive(next).faultLevel.faults[0].currentA).toBe(0);
    expect(standingConditions(next).map((item) => item.id)).toContain('lockout:ex-it-lv-cb');
    // Lockout holds the breaker open.
    const graph = buildGraph(next);
    expect(operateDevice(next, graph, 'ex-it-lv-cb').refused).toBe(true);
  });

  it('leaves the fault to the slower backup at the remote end when the intertrip channel has failed', () => {
    const doc = toggleChannel(transformerFault(), 'ex-it-87t', true);
    expect(standingConditions(doc).map((item) => item.id)).toContain('channel:ex-it-87t');
    const early = run(doc, 0, 200);
    expect(symbol(early, 'ex-it-lv-cb').operation?.switchState).toBe('open');
    expect(symbol(early, 'ex-it-hv-cb').operation?.switchState).toBe('closed');
    expect(early.operationEvents.some((event) => event.message.startsWith('Intertrip to REMOTE HV CB not received'))).toBe(true);
    const late = run(early, 250, 1500);
    expect(symbol(late, 'ex-it-hv-cb').operation?.switchState).toBe('open');
    expect(late.relays.find((relay) => relay.id === 'ex-it-hv-51')?.state).not.toBe('disabled');
  });

  it('shows the failed channel on the remote breaker trip sheet', () => {
    const doc = toggleChannel(example('example-transformer-intertrip'), 'ex-it-87t', true);
    const sheet = buildLadderSheet(doc, 'ex-it-hv-cb', 'Engineer', 'ansi')!;
    const receive = sheet.circuits[0].rungs.flatMap((rung) => rung.elements).find((element) => element.role === 'intertrip-receive')!;
    expect(receive).toMatchObject({ code: '85', action: { kind: 'toggle-channel', relayId: 'ex-it-87t' } });
    expect(receive.detail).toMatch(/CHANNEL FAIL/);
  });
});

describe('blocked busbar protection', () => {
  it('clears a busbar fault on the fast incomer element', () => {
    const analysis = analyseGrading(example('example-blocked-busbar'), { objectId: 'ex-gr-bus', type: 'A-B-C' })!;
    expect(analysis.firstToOperate?.relay.id).toBe('ex-gr-inc-relay');
    expect(analysis.firstToOperate?.timing?.operatingTimeMs).toBe(100);
  });

  it('is blocked by the feeder relay for a feeder fault, which the feeder clears', () => {
    const analysis = analyseGrading(example('example-blocked-busbar'), { objectId: 'ex-gr-remote-bus', type: 'A-B-C' })!;
    const fast = analysis.relays.find((item) => item.relay.id === 'ex-gr-inc-relay')!.timings.find((timing) => timing.functionId === 'ex-gr-inc-relay-fn-50bb')!;
    expect(fast.operatingTimeMs).toBeUndefined();
    expect(fast.blockedBy).toBe('ex-gr-fdr-relay');
    const next = run(faulted(example('example-blocked-busbar'), 'ex-gr-remote-bus'), 0, 400);
    expect(symbol(next, 'ex-gr-fdr-cb').operation?.switchState).toBe('open');
    expect(symbol(next, 'ex-gr-inc-cb').operation?.switchState).toBe('closed');
  });
});

describe('commissioning: test links and secondary injection', () => {
  const relayId = 'ex-gr-fdr-relay';

  it('trips the live feeder if the relay is injected with its trip links in', () => {
    const doc = startInjection(example('example-graded-feeders'), relayId, 5, 'phase', 0);
    const next = run(doc, 0, 600);
    expect(symbol(next, 'ex-gr-fdr-cb').operation?.switchState).toBe('open');
    expect(next.operationEvents.some((event) => event.source === 'injection-trip')).toBe(true);
  });

  it('times the relay without touching the breaker once the links are pulled, and records the result', () => {
    let doc = toggleTestLinks(example('example-graded-feeders'), relayId, 0);
    expect(standingConditions(doc).map((item) => item.id)).toContain(`test-links:${relayId}`);
    doc = startInjection(doc, relayId, 5, 'phase', 0);
    const next = run(doc, 0, 600);
    expect(symbol(next, 'ex-gr-fdr-cb').operation?.switchState).toBe('closed');
    const result = next.operationEvents.find((event) => event.source === 'relay-test-result');
    // 5 A on 400/1 is 2000 A primary, 5× a 400 A setting: SI TMS 0.1 gives 0.43 s.
    expect(result?.message).toMatch(/operated in 0\.43 s at 5\.00 A phase/);
    // The test set stops on the trip, and the relay resets.
    expect(next.relays.find((relay) => relay.id === relayId)?.injection).toBeUndefined();
    expect(run(next, 650, 700).relays.find((relay) => relay.id === relayId)?.state).toBe('idle');
  });

  it('reaches the earth element only with a single-phase injection', () => {
    let doc = toggleTestLinks(example('example-graded-feeders'), relayId, 0);
    doc = startInjection(doc, relayId, 0.5, 'phase', 0);
    // 0.5 A secondary = 200 A primary: under the 400 A phase setting, and a balanced injection has no residual.
    expect(run(doc, 0, 3000).operationEvents.some((event) => event.source === 'relay-test-result')).toBe(false);
    doc = startInjection(stopInjection(doc, relayId, 0), relayId, 0.5, 'earth', 0);
    expect(run(doc, 0, 3000).operationEvents.some((event) => event.source === 'relay-test-result')).toBe(true);
  });
});

describe('lesson: injection test without tripping the feeder', () => {
  const lesson = () => new Play(builtInScenarioPackages.find((pkg) => pkg.title === 'Injection test without tripping the feeder')!);
  const relayId = 'ex-gr-fdr-relay';

  it('is passed by pulling the links, injecting and restoring the links', () => {
    const game = lesson();
    game.doc = startInjection(toggleTestLinks(game.doc, relayId, 1), relayId, 5, 'phase', 1);
    game.doc = run(game.doc, 1, 700);
    game.evaluate();
    expect(game.result.success).toBe(false);
    game.doc = toggleTestLinks(game.doc, relayId, 800);
    game.evaluate();
    expect(game.result.success).toBe(true);
  });

  it('is failed by injecting with the links in', () => {
    const game = lesson();
    game.doc = run(startInjection(game.doc, relayId, 5, 'phase', 1), 1, 700);
    game.evaluate();
    expect(game.result.failed).toBe(true);
  });
});

describe('lesson: the intertrip that did not arrive', () => {
  const lesson = () => new Play(builtInScenarioPackages.find((pkg) => pkg.title === 'The intertrip that did not arrive')!);

  it('starts with the channel failed, so backup protection clears the fault late', () => {
    const game = lesson();
    expect(standingConditions(game.doc).map((item) => item.id)).toContain('channel:ex-it-87t');
    game.doc = run(game.doc, 0, 200);
    expect(symbol(game.doc, 'ex-it-hv-cb').operation?.switchState).toBe('closed');
    game.doc = run(game.doc, 250, 1500);
    expect(symbol(game.doc, 'ex-it-hv-cb').operation?.switchState).toBe('open');
    game.evaluate();
    expect(game.result.success).toBe(false);
  });

  it('is passed once the channel is restored', () => {
    const game = lesson();
    game.doc = run(game.doc, 0, 100);
    game.evaluate();
    game.doc = toggleChannel(run(game.doc, 150, 1500), 'ex-it-87t', false, 1600);
    game.evaluate();
    expect(game.result.success).toBe(true);
  });
});

describe('event log', () => {
  it('logs a lockout once, however long the relay stays tripped', () => {
    const doc = toggleChannel(faulted(example('example-transformer-intertrip'), 'ex-it-tx'), 'ex-it-87t', true);
    const next = run(doc, 0, 400);
    expect(next.operationEvents.filter((event) => event.source === 'lockout')).toHaveLength(1);
  });
});
