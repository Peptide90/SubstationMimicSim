import { describe, expect, it } from 'vitest';
import type { DrawingDocument } from '../drawing/model';
import { migrateDrawingDocument } from '../schema/documentSchema';
import { defeatInterlock, interlockRefusal, reportFaultyInterlock, resolveInterlocks } from '../secondary/interlocks';
import { builtInScenarioPackages } from '../scenarios/builtInScenarios';
import { recordScenarioOperation, startScenario } from '../scenarios/runner';
import { Play } from './helpers/play';
import { INTERLOCK_MCB_ID, setMcbClosed, setSupplyHealthy, STATION_DC_SUPPLY_ID } from '../secondary/ladder';
import { buildInterlockSheet } from '../secondary/ladderSheet';
import { templateLibrary } from '../templates';
import { extractTopology } from '../topology/extractTopology';
import { deriveOperationState, operateDevice } from '../topology/operation';

const example = (id: string): DrawingDocument => migrateDrawingDocument(templateLibrary.find((t) => t.id === id)!.create())!;
const radial = () => example('template-simple-radial-feeder');
const state = (doc: DrawingDocument, id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.operation?.switchState;

function requirements(doc: DrawingDocument, id: string) {
  const circuit = resolveInterlocks(doc, extractTopology(doc)).find((item) => item.objectId === id)!;
  return circuit.rungs[0].contacts.map((contact) => contact.source.kind === 'plant-aux' ? `${contact.source.objectId} ${contact.source.contact === 'b' ? 'open' : 'closed'}` : contact.source.kind === 'voltage-absent' ? `${contact.source.vtId} dead` : contact.source.kind).sort();
}

function run(doc: DrawingDocument, ...ids: string[]) {
  let next = doc;
  for (const id of ids) next = migrateDrawingDocument(operateDevice(next, extractTopology(next), id).doc)!;
  return next;
}

describe('generated interlocking', () => {
  it('reads the generic scheme off the topology', () => {
    const doc = radial();
    expect(requirements(doc, 'radial-ds1')).toEqual(['radial-cb open', 'radial-es1 open']);
    expect(requirements(doc, 'radial-ds2')).toEqual(['radial-cb open', 'radial-es2 open']);
    expect(requirements(doc, 'radial-es2')).toEqual(['radial-ds2 open', 'radial-vt dead']);
    // No VT measures the source side, so there is no dead-line check to make.
    expect(requirements(doc, 'radial-es1')).toEqual(['radial-ds1 open']);
  });

  it('never makes a bay disconnector wait on a bus coupler across the busbar', () => {
    const doc = example('template-double-busbar-bus-coupler');
    const coupler = doc.objects.symbols.filter((symbol) => symbol.type === 'circuit-breaker' && symbol.id.includes('coupler')).map((symbol) => symbol.id);
    expect(coupler.length).toBeGreaterThan(0);
    const bayDisconnectors = doc.objects.symbols.filter((symbol) => symbol.type === 'disconnector' && !symbol.id.includes('coupler'));
    for (const ds of bayDisconnectors) {
      for (const id of coupler) expect(requirements(doc, ds.id), ds.id).not.toContain(`${id} open`);
    }
  });

  it('gives every disconnector and earth switch in every template a permissive', () => {
    for (const template of templateLibrary) {
      const doc = migrateDrawingDocument(template.create())!;
      const devices = doc.objects.symbols.filter((symbol) => symbol.type === 'disconnector' || symbol.type === 'earth-switch');
      expect(resolveInterlocks(doc, extractTopology(doc)).map((circuit) => circuit.objectId).sort(), template.id).toEqual(devices.map((symbol) => symbol.id).sort());
    }
  });
});

describe('interlocks enforced', () => {
  it('refuses a disconnector on load and names every condition holding it', () => {
    const doc = radial();
    const result = operateDevice(doc, extractTopology(doc), 'radial-ds2');
    expect(result.refused).toBe(true);
    expect(result.reason).toBe('F1 DS2 interlocked: F1 CB is closed');
    expect(state(result.doc, 'radial-ds2')).toBe('closed');
    expect(result.doc.operationEvents.at(-1)).toMatchObject({ severity: 'alarm', source: 'interlock' });
  });

  it('refuses a line earth until the line is isolated and the VT shows it dead', () => {
    const doc = radial();
    expect(operateDevice(doc, extractTopology(doc), 'radial-es2').reason).toBe('F1 ES2 interlocked: F1 DS2 is closed; F1 VT shows voltage');
    const isolated = run(doc, 'radial-cb', 'radial-ds2');
    const earthed = operateDevice(isolated, extractTopology(isolated), 'radial-es2');
    expect(earthed.refused).toBeFalsy();
    expect(state(earthed.doc, 'radial-es2')).toBe('closed');
    // And the disconnector cannot now be closed onto the earth.
    expect(operateDevice(earthed.doc, extractTopology(earthed.doc), 'radial-ds2').reason).toMatch(/interlocked: F1 ES2 is closed/);
  });

  it('holds everything where it is when the interlocking supply is lost', () => {
    const open = run(radial(), 'radial-cb');
    const noMcb = setMcbClosed(open, INTERLOCK_MCB_ID, false);
    expect(operateDevice(noMcb, extractTopology(noMcb), 'radial-ds2').reason).toBe('F1 DS2 interlocked: Interlocking supply MCB is open');
    const noDc = setSupplyHealthy(open, STATION_DC_SUPPLY_ID, false);
    expect(operateDevice(noDc, extractTopology(noDc), 'radial-ds2').reason).toMatch(/interlocked: 110 V DC station battery lost/);
  });

  it('lets an override key defeat it, logged as an alarm', () => {
    const defeated = defeatInterlock(radial(), 'radial-ds2', true);
    expect(defeated.operationEvents.at(-1)).toMatchObject({ severity: 'alarm', message: 'Interlock defeated on F1 DS2: override key inserted' });
    expect(interlockRefusal(defeated, extractTopology(defeated), 'radial-ds2', deriveOperationState(defeated, extractTopology(defeated)))).toBeUndefined();
    const restored = defeatInterlock(defeated, 'radial-ds2', false);
    expect(restored.secondary?.overrides).toBeUndefined();
  });

  it('leaves the physics in place when an interlock is defeated: a disconnector closed live onto earth arcs', () => {
    let doc = run(radial(), 'radial-cb', 'radial-ds2', 'radial-es2');
    doc = defeatInterlock(doc, 'radial-ds2', true);
    doc = run(doc, 'radial-cb');
    const result = operateDevice(doc, extractTopology(doc), 'radial-ds2');
    expect(result.reason).toMatch(/arced/);
    expect(result.doc.objects.symbols.find((symbol) => symbol.id === 'radial-ds2')?.simulation?.damaged).toBe(true);
  });

  it('obeys a custom interlock stored on the drawing in place of the generated one', () => {
    const doc = radial();
    const topology = extractTopology(doc);
    const generated = resolveInterlocks(doc, topology).find((circuit) => circuit.objectId === 'radial-es2')!;
    // Miswired: the disconnector contact is missing, leaving only the VT check.
    const miswired = { ...generated, generated: false, rungs: [{ ...generated.rungs[0], contacts: generated.rungs[0].contacts.filter((contact) => contact.source.kind !== 'plant-aux') }, generated.rungs[1]] };
    const custom = migrateDrawingDocument({ ...doc, secondary: { supplies: [], mcbs: [], switches: [], circuits: [miswired] } })!;
    expect(requirements(custom, 'radial-es2')).toEqual(['radial-vt dead']);
  });
});

describe('interlocking sheet', () => {
  it('draws one permissive rung and one override rung per device, live as evaluated', () => {
    const doc = radial();
    const topology = extractTopology(doc);
    const sheet = buildInterlockSheet(doc, topology, deriveOperationState(doc, topology), 'Apprentice', 'ansi')!;
    expect(sheet.circuits).toHaveLength(1);
    const rungs = sheet.circuits[0].rungs;
    expect(rungs).toHaveLength(8);
    const es2 = rungs.find((rung) => rung.id === 'radial-es2-interlock-main')!;
    expect(es2.elements.map((element) => [element.code, element.conducts])).toEqual([['89b', false], ['27', false]]);
    expect(es2.coil).toMatchObject({ code: '3', detail: 'F1 ES2', energised: false });
    expect(rungs.find((rung) => rung.id === 'radial-es2-interlock-override')!.elements[0]).toMatchObject({ code: '43IO', action: { kind: 'toggle-override', objectId: 'radial-es2' } });
  });
});

describe('lesson: find the faulty interlock', () => {
  const lesson = () => new Play(builtInScenarioPackages.find((pkg) => pkg.title === 'Find the faulty interlock')!);

  it('ships with the line earth interlock wired to the wrong disconnector', () => {
    const game = lesson();
    expect(requirements(game.doc, 'radial-es2')).toEqual(['radial-ds1 open', 'radial-vt dead']);
    // The flaw is real: with DS1 open, it lets the line be earthed with DS2 still closed.
    game.operateAll('radial-cb', 'radial-ds1', 'radial-es2');
    expect(state(game.doc, 'radial-es2')).toBe('closed');
    expect(state(game.doc, 'radial-ds2')).toBe('closed');
  });

  it('is passed by reporting the miswired interlock and earthing the line properly', () => {
    const game = lesson();
    game.doc = reportFaultyInterlock(game.doc, 'radial-es2');
    game.evaluate();
    expect(game.completed('find-miswire')).toBe(true);
    game.operateAll('radial-cb', 'radial-ds2', 'radial-es2');
    // The miswire also holds the right sequence: it still waits on DS1.
    expect(game.doc.operationEvents.at(-1)?.message).toBe('F1 ES2 interlocked: F1 DS1 is closed');
    game.operateAll('radial-ds1', 'radial-es2');
    expect(game.result.success).toBe(true);
  });

  it('fails the learner who defeats the interlock instead', () => {
    const game = lesson();
    game.operateAll('radial-cb', 'radial-ds2');
    game.doc = defeatInterlock(game.doc, 'radial-es2', true);
    game.scenario = recordScenarioOperation(game.scenario, game.doc.operationEvents.at(-1)!, true);
    game.evaluate();
    expect(game.result.failed).toBe(true);
  });

  it('restores the shipped scheme and removes override keys on restart', () => {
    const game = lesson();
    const defeated = defeatInterlock(game.doc, 'radial-ds2', true);
    const restarted = startScenario(defeated, game.scenario).doc;
    expect(restarted.secondary?.overrides).toBeUndefined();
    expect(requirements(restarted, 'radial-es2')).toEqual(['radial-ds1 open', 'radial-vt dead']);
  });
});
