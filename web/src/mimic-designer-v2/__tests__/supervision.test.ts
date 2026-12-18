import { describe, expect, it } from 'vitest';
import type { DrawingDocument } from '../drawing/model';
import { deriveAlarms } from '../operate/alarms';
import { builtInScenarioPackages } from '../scenarios/builtInScenarios';
import { evaluateScenario } from '../scenarios/runner';
import { migrateDrawingDocument } from '../schema/documentSchema';
import { defeatInterlock } from '../secondary/interlocks';
import { INTERLOCK_MCB_ID, secondaryIds, setLocalRemote, setMcbClosed, setSupplyHealthy, STATION_DC_SUPPLY_ID } from '../secondary/ladder';
import { buildLadderSheet } from '../secondary/ladderSheet';
import { standingConditions } from '../secondary/supervision';
import { deriveSimulationState } from '../simulation/powerFlow';
import { stepProtection } from '../simulation/protection';
import { templateLibrary } from '../templates';
import { extractTopology } from '../topology/extractTopology';
import { deriveOperationState } from '../topology/operation';
import { Play } from './helpers/play';

const example = (id: string): DrawingDocument => migrateDrawingDocument(templateLibrary.find((t) => t.id === id)!.create())!;
const step = (doc: DrawingDocument, now: number) => {
  const graph = extractTopology(doc);
  return stepProtection(doc, deriveSimulationState(doc, graph, deriveOperationState(doc, graph)), now);
};

describe('standing conditions', () => {
  it('are quiet on a healthy drawing', () => {
    for (const template of templateLibrary) expect(standingConditions(migrateDrawingDocument(template.create())!), template.id).toEqual([]);
  });

  it('raise trip circuit supervision when a trip circuit could not trip its breaker, and clear when put right', () => {
    const doc = example('example-earth-fault-trip');
    const off = setMcbClosed(doc, secondaryIds.tripMcb('ex-earth-fault-cb'), false);
    expect(standingConditions(off)).toEqual([expect.objectContaining({ id: 'tcs:ex-earth-fault-cb-trip-circuit', priority: 1, text: 'TRIP CIRCUIT SUPERVISION — PROT CB: trip supply MCB open' })]);
    expect(standingConditions(setMcbClosed(off, secondaryIds.tripMcb('ex-earth-fault-cb'), true))).toEqual([]);
    expect(buildLadderSheet(off, 'ex-earth-fault-cb')!.circuits.find((circuit) => circuit.kind === 'trip')!.supervision).toBe('alarm');
  });

  it('report a lost battery, every trip circuit it kills, Local, the interlocking supply and defeated interlocks', () => {
    const doc = example('example-earth-fault-trip');
    expect(standingConditions(setSupplyHealthy(doc, STATION_DC_SUPPLY_ID, false)).map((item) => item.id)).toEqual(expect.arrayContaining(['dc-fail:dc-110v', 'tcs:ex-earth-fault-cb-trip-circuit', 'close-supply:ex-earth-fault-cb-close-circuit']));
    expect(standingConditions(setLocalRemote(doc, secondaryIds.localRemote('ex-earth-fault-cb'), 'local'))[0].text).toMatch(/IN LOCAL/);
    expect(standingConditions(setMcbClosed(doc, INTERLOCK_MCB_ID, false))[0].id).toBe('interlock-supply');
    expect(standingConditions(defeatInterlock(doc, 'ex-earth-fault-ds2', true))[0].text).toBe('INTERLOCK DEFEATED — PROT DS2');
  });

  it('head the alarm list as standing alarms that can be acknowledged', () => {
    const doc = setMcbClosed(example('example-earth-fault-trip'), secondaryIds.tripMcb('ex-earth-fault-cb'), false);
    const alarms = deriveAlarms(doc.operationEvents, new Set(['standing:tcs:ex-earth-fault-cb-trip-circuit']), standingConditions(doc));
    expect(alarms[0]).toMatchObject({ standing: true, priority: 1, acknowledged: true });
  });
});

describe('protection steps in real time', () => {
  it('returns the same document when nothing changes', () => {
    const doc = example('example-earth-fault-trip');
    expect(step(doc, 1_000)).toBe(doc);
  });
});

describe('lesson: the breaker that did not trip', () => {
  const lesson = () => new Play(builtInScenarioPackages.find((pkg) => pkg.title === 'The breaker that did not trip')!);

  it('starts with the relay able to trip but the breaker unable to open, and TCS in alarm', () => {
    const game = lesson();
    game.doc = step(step(game.doc, 1_000_000), 1_010_000);
    game.evaluate();
    expect(game.doc.relays[0].state).toBe('tripped');
    expect(game.doc.objects.symbols.find((symbol) => symbol.id === 'ex-earth-fault-cb')?.operation?.switchState).toBe('closed');
    expect(standingConditions(game.doc).map((item) => item.id)).toContain('tcs:ex-earth-fault-cb-trip-circuit');
    expect(game.result.success).toBeFalsy();
    expect(game.result.failed).toBeFalsy();
  });

  it('is passed by putting the trip supply back: protection then opens the breaker', () => {
    const game = lesson();
    game.doc = step(step(game.doc, 1_000_000), 1_010_000);
    game.doc = setMcbClosed(game.doc, secondaryIds.tripMcb('ex-earth-fault-cb'), true);
    game.doc = step(game.doc, 1_010_250);
    const result = evaluateScenario(game.doc, game.scenario);
    expect(result.doc.objects.symbols.find((symbol) => symbol.id === 'ex-earth-fault-cb')?.operation?.switchState).toBe('open');
    expect(result.success).toBe(true);
  });
});
