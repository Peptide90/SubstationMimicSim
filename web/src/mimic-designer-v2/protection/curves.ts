import type { DrawingDocument, RelayCurveType, RelayFunction, RelaySettings } from '../drawing/model';

/**
 * Time–current characteristics. The same definitions drive trip timing in the
 * protection engine and the curves drawn on the grading sheet, so what is drawn
 * is what trips.
 */

export type CurveType = RelayCurveType;

export const CURVES: Record<CurveType, { label: string; short: string; k?: number; alpha?: number }> = {
  DT: { label: 'Definite time', short: 'DT' },
  'IEC-SI': { label: 'IEC standard inverse', short: 'SI', k: 0.14, alpha: 0.02 },
  'IEC-VI': { label: 'IEC very inverse', short: 'VI', k: 13.5, alpha: 1 },
  'IEC-EI': { label: 'IEC extremely inverse', short: 'EI', k: 80, alpha: 2 },
  'IEC-LTI': { label: 'IEC long-time inverse', short: 'LTI', k: 120, alpha: 1 }
};
export const CURVE_ORDER: CurveType[] = ['DT', 'IEC-SI', 'IEC-VI', 'IEC-EI', 'IEC-LTI'];

/** Inverse curves are defined from 1.1× setting and flatten beyond 20× setting, as most relays do. */
const MIN_MULTIPLE = 1.1;
const MAX_MULTIPLE = 20;
/** Instantaneous elements still take a few cycles. */
export const INSTANTANEOUS_MS = 40;

export const DEFAULT_TMS = 0.1;

/** Fault current functions that time on a characteristic. Others (breaker fail, thermal…) are definite time. */
export function isCurrentFunction(type: RelayFunction['type']): boolean {
  return ['overcurrent', 'earth-fault', 'directional-overcurrent', 'directional-earth-fault'].includes(type);
}

export function curveOf(fn: Pick<RelayFunction, 'curve' | 'instantaneous'>): CurveType {
  return fn.curve ?? 'DT';
}

/**
 * Operating time in ms at a measured current, or undefined when the function
 * would not operate (below its setting).
 */
export function operatingTimeMs(fn: Pick<RelayFunction, 'curve' | 'tms' | 'timeDelayMs' | 'instantaneous'>, measuredA: number, settingA: number): number | undefined {
  if (!(settingA > 0) || measuredA < settingA) return undefined;
  if (fn.instantaneous) return INSTANTANEOUS_MS;
  const curve = CURVES[curveOf(fn)];
  if (!curve.k || !curve.alpha) return fn.timeDelayMs;
  const multiple = Math.min(MAX_MULTIPLE, Math.max(MIN_MULTIPLE, measuredA / settingA));
  if (measuredA / settingA < MIN_MULTIPLE) return undefined;
  const seconds = ((fn.tms ?? DEFAULT_TMS) * curve.k) / (multiple ** curve.alpha - 1);
  return Math.round(seconds * 1000);
}

/** The setting a function times against, in primary amps. */
export function functionSettingA(relay: RelaySettings, fn: RelayFunction): number {
  if (fn.pickupThreshold !== undefined) return fn.pickupThreshold;
  return fn.type.includes('earth') ? relay.earthFaultPickupA ?? relay.pickupCurrentA : relay.pickupCurrentA;
}

/** "600/1" → { primary: 600, secondary: 1 }. */
export function parseCtRatio(ratio: string | undefined): { primary: number; secondary: number } | undefined {
  const match = ratio?.match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*A?\s*$/i);
  if (!match) return undefined;
  const primary = Number(match[1]);
  const secondary = Number(match[2]);
  return primary > 0 && secondary > 0 ? { primary, secondary } : undefined;
}

export function toSecondary(primaryA: number, ratio: string | undefined): number | undefined {
  const parsed = parseCtRatio(ratio);
  return parsed ? (primaryA * parsed.secondary) / parsed.primary : undefined;
}

export function toPrimary(secondaryA: number, ratio: string | undefined): number | undefined {
  const parsed = parseCtRatio(ratio);
  return parsed ? (secondaryA * parsed.primary) / parsed.secondary : undefined;
}

export function describeSetting(relay: RelaySettings, fn: RelayFunction, ctRatio?: string): string {
  const setting = functionSettingA(relay, fn);
  const secondary = toSecondary(setting, ctRatio);
  const timing = fn.instantaneous ? 'instantaneous' : curveOf(fn) === 'DT' ? `${(fn.timeDelayMs / 1000).toFixed(2)} s DT` : `${CURVES[curveOf(fn)].short} TMS ${(fn.tms ?? DEFAULT_TMS).toFixed(3)}`;
  return `Is ${Math.round(setting)} A${secondary !== undefined ? ` (${secondary.toFixed(2)} A sec at ${ctRatio})` : ''}, ${timing}`;
}

/** The relay's CT ratio: a ratio on its current input, else the CT symbol it reads. */
export function relayCtRatio(doc: DrawingDocument, relayId: string): string | undefined {
  const relay = doc.relays.find((item) => item.id === relayId);
  const input = relay?.inputs?.find((item) => item.quantity === 'current' || item.quantity === 'earth-residual-current');
  if (input?.ctRatio) return input.ctRatio;
  return input?.sourceObjectId ? doc.objects.symbols.find((item) => item.id === input.sourceObjectId)?.engineering?.ctRatio : undefined;
}
