import type { DrawingDocument, OperationEvent, RelaySettings } from '../drawing/model';
import { functionSettingA, operatingTimeMs, relayCtRatio, toPrimary } from '../protection/curves';
import { relayFunctions } from '../simulation/protection';
import { setChannelFailed, setTestLinks } from './ladder';

/**
 * Commissioning and maintenance on a live relay: pulling its trip test links,
 * secondary injection, and the intertrip channel. Each change is logged, as it
 * would be in the test record.
 */

const relayName = (doc: DrawingDocument, relayId: string) => doc.relays.find((relay) => relay.id === relayId)?.name ?? relayId;

function log(doc: DrawingDocument, message: string, source: string, severity: OperationEvent['severity'], relayId?: string, now = Date.now()): DrawingDocument {
  return {
    ...doc,
    operationEvents: [...doc.operationEvents, { id: `event-${now}-${source}-${doc.operationEvents.length}`, timestamp: new Date(now).toISOString(), message, source, severity, targetObjectId: relayId }]
  };
}

export function toggleTestLinks(doc: DrawingDocument, relayId: string, now = Date.now()): DrawingDocument {
  const open = !doc.relays.find((relay) => relay.id === relayId)?.testLinksOpen;
  const next = setTestLinks(doc, relayId, open);
  return log(next, open ? `${relayName(doc, relayId)} trip test links pulled: trips isolated for testing` : `${relayName(doc, relayId)} trip test links restored: protection back in service`, 'relay-test', open ? 'alarm' : 'operation', relayId, now);
}

export function toggleChannel(doc: DrawingDocument, relayId: string, failed: boolean, now = Date.now()): DrawingDocument {
  const next = setChannelFailed(doc, relayId, failed);
  return log(next, failed ? `Intertrip channel from ${relayName(doc, relayId)} failed` : `Intertrip channel from ${relayName(doc, relayId)} restored`, 'intertrip', failed ? 'alarm' : 'operation', relayId, now);
}

/** What the test set expects: the operating time of the element under test at the injected current. */
export function expectedInjectionTimeMs(doc: DrawingDocument, relay: RelaySettings): number | undefined {
  if (!relay.injection) return undefined;
  const primary = injectedPrimaryA(doc, relay);
  const times = relayFunctions(relay)
    .filter((fn) => fn.enabled && (relay.injection!.element === 'earth' ? fn.type.includes('earth') : fn.type === 'overcurrent' || fn.type === 'directional-overcurrent'))
    .map((fn) => operatingTimeMs(fn, primary, functionSettingA(relay, fn)))
    .filter((time): time is number => time !== undefined);
  return times.length ? Math.min(...times) : undefined;
}

/** The injected secondary current referred to the primary through the relay's CT ratio (1:1 with no ratio). */
export function injectedPrimaryA(doc: DrawingDocument, relay: RelaySettings): number {
  if (!relay.injection) return 0;
  return toPrimary(relay.injection.secondaryA, relayCtRatio(doc, relay.id)) ?? relay.injection.secondaryA;
}

export function startInjection(doc: DrawingDocument, relayId: string, secondaryA: number, element: 'phase' | 'earth', now = Date.now()): DrawingDocument {
  const relay = doc.relays.find((item) => item.id === relayId);
  if (!relay) return doc;
  const next = { ...doc, relays: doc.relays.map((item) => (item.id === relayId ? { ...item, injection: { secondaryA, element, startedAt: new Date(now).toISOString() } } : item)) };
  const linkWarning = relay.testLinksOpen ? '' : ' WITH TRIP LINKS IN';
  return log(next, `Secondary injection started on ${relay.name}: ${secondaryA.toFixed(2)} A ${element === 'earth' ? 'earth' : 'phase'}${linkWarning}`, 'relay-test', relay.testLinksOpen ? 'operation' : 'warning', relayId, now);
}

export function stopInjection(doc: DrawingDocument, relayId: string, now = Date.now()): DrawingDocument {
  const relay = doc.relays.find((item) => item.id === relayId);
  if (!relay?.injection) return doc;
  const next = { ...doc, relays: doc.relays.map((item) => (item.id === relayId ? { ...item, injection: undefined } : item)) };
  return log(next, `Secondary injection stopped on ${relay.name}`, 'relay-test', 'operation', relayId, now);
}
