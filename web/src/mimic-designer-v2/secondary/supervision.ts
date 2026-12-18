import type { DrawingDocument } from '../drawing/model';
import { circuitsFor, evaluateCircuit, INTERLOCK_MCB_ID, resolveSecondary } from './ladder';

/**
 * Standing conditions the secondary systems report to the control room
 * (Phase D). Unlike event alarms they last as long as the condition does, and
 * clear by themselves when it is put right.
 *
 * Trip circuit supervision watches each trip circuit's supply continuity. The
 * generic scheme has no wiring faults to find, so in this model it alarms when
 * the circuit's MCB is open or its DC supply is lost — exactly the conditions
 * under which the breaker could not trip.
 */
export interface StandingCondition {
  id: string;
  /** 1 is most urgent. */
  priority: 1 | 2 | 3;
  text: string;
  objectId?: string;
}

export function standingConditions(doc: DrawingDocument): StandingCondition[] {
  const model = resolveSecondary(doc);
  const conditions: StandingCondition[] = [];
  const name = (id: string) => doc.objects.symbols.find((symbol) => symbol.id === id)?.label?.text?.trim() || id;

  for (const supply of model.supplies) {
    if (!supply.healthy) conditions.push({ id: `dc-fail:${supply.id}`, priority: 1, text: `DC SUPPLY FAIL — ${supply.name}` });
  }
  for (const breaker of doc.objects.symbols.filter((symbol) => symbol.type === 'circuit-breaker')) {
    for (const circuit of circuitsFor(model, breaker.id, 'trip')) {
      const evaluation = evaluateCircuit(doc, circuit, {}, model);
      if (!evaluation.supplied) conditions.push({ id: `tcs:${circuit.id}`, priority: 1, text: `TRIP CIRCUIT SUPERVISION — ${name(breaker.id)}: ${evaluation.deadBecause === 'mcb' ? 'trip supply MCB open' : 'no DC supply'}`, objectId: breaker.id });
    }
    for (const circuit of circuitsFor(model, breaker.id, 'close')) {
      const evaluation = evaluateCircuit(doc, circuit, {}, model);
      if (!evaluation.supplied) conditions.push({ id: `close-supply:${circuit.id}`, priority: 3, text: `CLOSE SUPPLY FAIL — ${name(breaker.id)}`, objectId: breaker.id });
    }
    if (breaker.operation?.lockout) conditions.push({ id: `lockout:${breaker.id}`, priority: 1, text: `${name(breaker.id)} LOCKED OUT (86) — reset before closing`, objectId: breaker.id });
    const lr = model.switches.find((item) => item.breakerId === breaker.id);
    if (lr?.position === 'local') conditions.push({ id: `local:${lr.id}`, priority: 3, text: `${name(breaker.id)} IN LOCAL — remote control blocked`, objectId: breaker.id });
  }
  const interlockMcb = model.mcbs.find((mcb) => mcb.id === INTERLOCK_MCB_ID);
  if (interlockMcb && !interlockMcb.closed) conditions.push({ id: 'interlock-supply', priority: 2, text: 'INTERLOCKING SUPPLY FAIL — all disconnectors and earth switches held' });
  for (const objectId of model.overrides ?? []) {
    conditions.push({ id: `override:${objectId}`, priority: 2, text: `INTERLOCK DEFEATED — ${name(objectId)}`, objectId });
  }
  for (const relay of doc.relays) {
    if (relay.testLinksOpen) conditions.push({ id: `test-links:${relay.id}`, priority: 2, text: `PROTECTION OUT OF SERVICE — ${relay.name}: trip test links pulled`, objectId: relay.tripTargetBreakerIds[0] });
  }
  for (const relayId of model.failedChannels ?? []) {
    conditions.push({ id: `channel:${relayId}`, priority: 2, text: `INTERTRIP CHANNEL FAIL — ${doc.relays.find((relay) => relay.id === relayId)?.name ?? relayId}` });
  }
  return conditions;
}
