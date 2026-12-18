import type { DrawingDocument, FaultType, LearningTier, RelayFunction } from '../../drawing/model';
import { isTierAtLeast } from '../../learning/tiers';
import { CURVE_ORDER, CURVES, curveOf, DEFAULT_TMS, functionSettingA, operatingTimeMs, toSecondary } from '../../protection/curves';
import { relayCtRatio, type GradingAnalysis, type GradingRelay, type HypotheticalFault } from '../../protection/grading';
import { FAULT_MODEL_NOTE, formatAmps } from '../../simulation/faultLevel';
import { relayFunctions } from '../../simulation/protection';
import { expectedInjectionTimeMs } from '../../secondary/commissioning';
import { useState } from 'react';

type Props = {
  doc: DrawingDocument;
  number: string;
  analysis?: GradingAnalysis;
  study?: HypotheticalFault;
  onStudy: (study: HypotheticalFault | undefined) => void;
  onChangeFunction: (relayId: string, functionId: string, patch: Partial<RelayFunction>) => void;
  tier: LearningTier;
  editable: boolean;
  onToggleLinks: (relayId: string) => void;
  onInject: (relayId: string, secondaryA: number, element: 'phase' | 'earth') => void;
  onStopInjection: (relayId: string) => void;
};

const WIDTH = 760;
const HEIGHT = 480;
const PLOT = { left: 70, right: WIDTH - 24, top: 24, bottom: HEIGHT - 50 };
const TIME_RANGE = [0.01, 100];
const COLOURS = ['#c0262d', '#1f4e9c', '#2f7d32', '#9c5a1f', '#6b3fa0', '#00838f'];
const STUDY_TYPES: { type: FaultType; label: string }[] = [
  { type: 'A-B-C', label: 'Three-phase' },
  { type: 'A-B', label: 'Phase to phase' },
  { type: 'A-E', label: 'Phase to earth' },
  { type: 'high-impedance', label: 'High impedance earth' }
];

const nameOf = (doc: DrawingDocument, id: string) =>
  doc.objects.symbols.find((item) => item.id === id)?.label?.text?.trim()
  || doc.objects.busbars.find((item) => item.id === id)?.label?.text?.trim()
  || doc.objects.conductors.find((item) => item.id === id)?.label?.text?.trim()
  || id;

const seconds = (ms?: number) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(2)} s`);

/**
 * Protect › Time–current grading. The curves are drawn from the same
 * definitions the protection engine trips on, and the fault current is the
 * engine's own fault model, so the chart is what will happen.
 */
export function GradingSheetView({ doc, number, analysis, study, onStudy, onChangeFunction, tier, editable, onToggleLinks, onInject, onStopInjection }: Props) {
  const [testCurrent, setTestCurrent] = useState<Record<string, { amps: number; element: 'phase' | 'earth' }>>({});
  const showCommissioning = isTierAtLeast(tier, 'Engineer');
  const relays = analysis ? [...analysis.relays, ...analysis.elsewhere] : [];
  const faultable = [
    ...doc.objects.busbars.map((item) => ({ id: item.id, name: nameOf(doc, item.id) })),
    ...doc.objects.conductors.filter((item) => item.label?.text || item.conductorStyle === 'overhead-line').map((item) => ({ id: item.id, name: nameOf(doc, item.id) }))
  ];
  const activeFault = doc.faults.find((fault) => fault.active);
  const showDetail = isTierAtLeast(tier, 'Apprentice');

  // Current axis: a decade below the lowest setting to a decade above the fault current.
  const settings = doc.relays.flatMap((relay) => relayFunctions(relay).filter((fn) => fn.type === 'overcurrent' || fn.type === 'earth-fault').map((fn) => functionSettingA(relay, fn)));
  const lowA = 10 ** Math.floor(Math.log10(Math.max(1, Math.min(...settings, 1000)) / 2));
  const highA = 10 ** Math.ceil(Math.log10(Math.max(analysis?.faultCurrentA ?? 0, ...settings.map((value) => value * 20), 1000)));
  const x = (amps: number) => PLOT.left + ((Math.log10(amps) - Math.log10(lowA)) / (Math.log10(highA) - Math.log10(lowA))) * (PLOT.right - PLOT.left);
  const y = (time: number) => PLOT.bottom - ((Math.log10(Math.min(TIME_RANGE[1], Math.max(TIME_RANGE[0], time))) - Math.log10(TIME_RANGE[0])) / (Math.log10(TIME_RANGE[1]) - Math.log10(TIME_RANGE[0]))) * (PLOT.bottom - PLOT.top);
  const decades = (from: number, to: number) => Array.from({ length: Math.round(Math.log10(to / from)) + 1 }, (_, index) => from * 10 ** index);

  const curvePath = (fn: RelayFunction, settingA: number) => {
    const points: string[] = [];
    for (let step = 0; step <= 120; step += 1) {
      const amps = settingA * 10 ** (Math.log10(1.1) + (step / 120) * (Math.log10(highA / settingA) - Math.log10(1.1)));
      const ms = operatingTimeMs(fn, amps, settingA);
      if (ms === undefined || amps > highA) continue;
      points.push(`${points.length ? 'L' : 'M'} ${x(amps).toFixed(1)} ${y(ms / 1000).toFixed(1)}`);
    }
    // Vertical start at the setting, as relays are drawn.
    return points.length ? `M ${x(settingA * 1.1).toFixed(1)} ${PLOT.top} ${points.join(' ').replace(/^M/, 'L')}` : '';
  };

  const colourFor = (relayId: string) => COLOURS[Math.max(0, doc.relays.findIndex((relay) => relay.id === relayId)) % COLOURS.length];
  const plotted = doc.relays.flatMap((relay) => relayFunctions(relay).filter((fn) => fn.enabled && (fn.type === 'overcurrent' || fn.type === 'earth-fault')).map((fn) => ({ relay, fn, setting: functionSettingA(relay, fn) })));
  const headline = summarise(doc, analysis);

  return (
    <div className='mimic-v2-sheet-viewer'>
      <div className='mimic-v2-grading-paper'>
        <header className='mimic-v2-grading-title'>
          <span>{number}</span>
          <h2>Time–current grading</h2>
          <span>{doc.name}</span>
        </header>

        <div className='mimic-v2-grading-study'>
          <label>Study fault on
            <select aria-label='Study fault location' value={study?.objectId ?? (activeFault ? '__active' : '')} onChange={(event) => {
              const value = event.target.value;
              onStudy(value && value !== '__active' ? { objectId: value, type: study?.type ?? 'A-B-C' } : undefined);
            }}>
              {activeFault ? <option value='__active'>The fault on the drawing ({nameOf(doc, activeFault.targetObjectId ?? '')})</option> : <option value=''>Choose where to put a fault…</option>}
              {faultable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {study && <label>Type
            <select aria-label='Study fault type' value={study.type} onChange={(event) => onStudy({ ...study, type: event.target.value as FaultType })}>
              {STUDY_TYPES.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}
            </select>
          </label>}
          {analysis && <strong>Fault current {formatAmps(analysis.faultCurrentA)}</strong>}
          {study && <span className='mimic-v2-grading-note'>A study only: the drawing is not changed.</span>}
        </div>

        {headline && <p className={`mimic-v2-grading-headline ${analysis?.discriminates ? 'ok' : 'problem'}`}>{headline}</p>}

        <svg className='mimic-v2-grading-chart' viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role='img' aria-label='Time–current characteristics'>
          <rect x={PLOT.left} y={PLOT.top} width={PLOT.right - PLOT.left} height={PLOT.bottom - PLOT.top} className='frame' />
          {decades(lowA, highA).map((amps) => <g key={`x${amps}`}>
            <line x1={x(amps)} x2={x(amps)} y1={PLOT.top} y2={PLOT.bottom} className='grid' />
            <text x={x(amps)} y={PLOT.bottom + 16} textAnchor='middle' className='tick'>{formatAmps(amps)}</text>
          </g>)}
          {decades(TIME_RANGE[0], TIME_RANGE[1]).map((time) => <g key={`y${time}`}>
            <line x1={PLOT.left} x2={PLOT.right} y1={y(time)} y2={y(time)} className='grid' />
            <text x={PLOT.left - 6} y={y(time) + 4} textAnchor='end' className='tick'>{time >= 1 ? `${time} s` : `${time * 1000} ms`}</text>
          </g>)}
          <text x={(PLOT.left + PLOT.right) / 2} y={HEIGHT - 12} textAnchor='middle' className='axis'>Current, primary amps (log)</text>
          <text x={16} y={(PLOT.top + PLOT.bottom) / 2} textAnchor='middle' className='axis' transform={`rotate(-90 16 ${(PLOT.top + PLOT.bottom) / 2})`}>Operating time (log)</text>
          {analysis && analysis.faultCurrentA > 0 && <g>
            <line x1={x(analysis.faultCurrentA)} x2={x(analysis.faultCurrentA)} y1={PLOT.top} y2={PLOT.bottom} className='fault-line' />
            <text x={x(analysis.faultCurrentA) + 4} y={PLOT.top + 12} className='fault-label'>Fault {formatAmps(analysis.faultCurrentA)}</text>
          </g>}
          {plotted.map(({ relay, fn, setting }) => <path key={`${relay.id}-${fn.id}`} d={curvePath(fn, setting)} className={`curve ${fn.type === 'earth-fault' ? 'earth' : ''}`} stroke={colourFor(relay.id)}><title>{`${relay.name} ${fn.type === 'earth-fault' ? '51N' : '51'}: ${CURVES[curveOf(fn)].label}`}</title></path>)}
          {relays.map((item) => item.timing?.operatingTimeMs !== undefined && <g key={`op-${item.relay.id}`}>
            <circle cx={x(item.timing.measuredA)} cy={y(item.timing.operatingTimeMs / 1000)} r={5} fill={colourFor(item.relay.id)} />
            <text x={x(item.timing.measuredA) + 8} y={y(item.timing.operatingTimeMs / 1000) - 6} className='op-label' fill={colourFor(item.relay.id)}>{item.relay.name} {seconds(item.timing.operatingTimeMs)}</text>
          </g>)}
          <g transform={`translate(${PLOT.left + 12},${PLOT.bottom - 14 - doc.relays.length * 16})`}>
            {doc.relays.map((relay, index) => <g key={relay.id} transform={`translate(0,${index * 16})`}>
              <line x1={0} x2={22} y1={0} y2={0} stroke={colourFor(relay.id)} strokeWidth={2.5} />
              <text x={28} y={4} className='legend'>{relay.name}</text>
            </g>)}
            <g transform={`translate(0,${doc.relays.length * 16})`}><line x1={0} x2={22} y1={0} y2={0} className='curve earth' stroke='#555' /><text x={28} y={4} className='legend'>dashed: earth fault (51N)</text></g>
          </g>
        </svg>

        <table className='mimic-v2-grading-table'>
          <thead><tr><th>Relay</th><th>Element</th><th>Setting (primary)</th>{showDetail && <th>CT · secondary</th>}<th>Curve</th><th>TMS / delay</th><th>Sees</th><th>Operates</th></tr></thead>
          <tbody>
            {doc.relays.flatMap((relay) => relayFunctions(relay).filter((fn) => fn.type === 'overcurrent' || fn.type === 'earth-fault').map((fn) => {
              const setting = functionSettingA(relay, fn);
              const ratio = relayCtRatio(doc, relay.id);
              const timing = relays.find((item) => item.relay.id === relay.id)?.timings.find((item) => item.functionId === fn.id);
              const inverse = curveOf(fn) !== 'DT';
              return <tr key={`${relay.id}-${fn.id}`} className={analysis?.firstToOperate?.relay.id === relay.id && analysis.firstToOperate.timing?.functionId === fn.id ? 'first' : ''}>
                <td><span className='swatch' style={{ background: colourFor(relay.id) }} />{relay.name}{relay.tripTargetBreakerIds[0] ? <small> → {nameOf(doc, relay.tripTargetBreakerIds[0])}</small> : null}</td>
                <td>{fn.type === 'earth-fault' ? '51N earth fault' : '51 overcurrent'}</td>
                <td>{editable ? <input type='number' min={1} aria-label={`${relay.name} ${fn.type} setting`} value={Math.round(setting)} onChange={(event) => Number(event.target.value) > 0 && onChangeFunction(relay.id, fn.id, { pickupThreshold: Number(event.target.value) })} /> : `${Math.round(setting)}`} A</td>
                {showDetail && <td>{ratio ? `${ratio} · ${toSecondary(setting, ratio)!.toFixed(2)} A` : '—'}</td>}
                <td>{editable ? <select aria-label={`${relay.name} ${fn.type} curve`} value={curveOf(fn)} onChange={(event) => onChangeFunction(relay.id, fn.id, { curve: event.target.value as RelayFunction['curve'] })}>{CURVE_ORDER.map((curve) => <option key={curve} value={curve}>{CURVES[curve].short}</option>)}</select> : CURVES[curveOf(fn)].short}</td>
                <td>{inverse
                  ? editable ? <input type='number' min={0.01} max={1.5} step={0.025} aria-label={`${relay.name} ${fn.type} TMS`} value={fn.tms ?? DEFAULT_TMS} onChange={(event) => Number(event.target.value) > 0 && onChangeFunction(relay.id, fn.id, { tms: Number(event.target.value) })} /> : (fn.tms ?? DEFAULT_TMS).toFixed(3)
                  : editable ? <><input type='number' min={0} step={50} aria-label={`${relay.name} ${fn.type} delay`} value={fn.timeDelayMs} onChange={(event) => onChangeFunction(relay.id, fn.id, { timeDelayMs: Math.max(0, Number(event.target.value)) })} /> ms</> : seconds(fn.timeDelayMs)}</td>
                <td>{timing ? formatAmps(timing.measuredA) : '—'}</td>
                <td>{timing?.operatingTimeMs !== undefined ? seconds(timing.operatingTimeMs) : timing ? 'does not operate' : '—'}</td>
              </tr>;
            }))}
          </tbody>
        </table>

        {analysis && analysis.pairs.length > 0 && <ul className='mimic-v2-grading-pairs'>
          {analysis.pairs.map((pair) => <li key={`${pair.downstream.relay.id}-${pair.upstream.relay.id}`} className={pair.ok ? 'ok' : 'problem'}>
            <strong>{pair.downstream.relay.name} → {pair.upstream.relay.name}</strong>: {pair.marginMs !== undefined ? `margin ${seconds(pair.marginMs)}` : 'no margin to measure'}{pair.problem ? ` — ${pair.problem}` : ` — at least ${seconds(analysis.requiredMarginMs)}, good`}
          </li>)}
        </ul>}

        {showCommissioning && <section className='mimic-v2-commissioning'>
          <h3>Commissioning · secondary injection</h3>
          <p>Pull a relay's trip test links before injecting it: with the links in, the injected relay trips its breaker for real.</p>
          <table className='mimic-v2-grading-table'>
            <thead><tr><th>Relay</th><th>Trip links</th><th>Inject (secondary)</th><th>Expected</th><th>Last result</th></tr></thead>
            <tbody>
              {doc.relays.filter((relay) => relayFunctions(relay).some((fn) => fn.type === 'overcurrent' || fn.type === 'earth-fault')).map((relay) => {
                const test = testCurrent[relay.id] ?? { amps: 5, element: 'phase' as const };
                const result = [...doc.operationEvents].reverse().find((event) => event.source === 'relay-test-result' && event.targetObjectId === relay.id);
                const expected = relay.injection ? expectedInjectionTimeMs(doc, relay) : undefined;
                return <tr key={relay.id} className={relay.testLinksOpen ? 'links-out' : ''}>
                  <td>{relay.name}</td>
                  <td><button type='button' className={`mimic-v2-chip ${relay.testLinksOpen ? 'active' : ''}`} onClick={() => onToggleLinks(relay.id)}>{relay.testLinksOpen ? 'OUT — restore' : 'IN — pull'}</button></td>
                  <td>{relay.injection
                    ? <>{relay.injection.secondaryA.toFixed(2)} A {relay.injection.element} · <button type='button' className='mimic-v2-chip' onClick={() => onStopInjection(relay.id)}>Stop</button></>
                    : <>
                      <input type='number' min={0.05} step={0.1} aria-label={`${relay.name} injection current`} value={test.amps} onChange={(event) => setTestCurrent({ ...testCurrent, [relay.id]: { ...test, amps: Number(event.target.value) } })} /> A{' '}
                      <select aria-label={`${relay.name} injection element`} value={test.element} onChange={(event) => setTestCurrent({ ...testCurrent, [relay.id]: { ...test, element: event.target.value as 'phase' | 'earth' } })}><option value='phase'>3-phase</option><option value='earth'>1-phase (earth)</option></select>{' '}
                      <button type='button' className='mimic-v2-chip' disabled={!(test.amps > 0)} onClick={() => onInject(relay.id, test.amps, test.element)}>Inject</button>
                    </>}</td>
                  <td>{relay.injection ? (expected !== undefined ? seconds(expected) : 'will not operate') : '—'}</td>
                  <td>{result?.message.replace(/^Secondary injection: /, '') ?? '—'}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </section>}

        <footer className='mimic-v2-grading-notes'>
          <p>Relays are listed nearest the fault first. A grading margin of {seconds(analysis?.requiredMarginMs ?? 300)} covers the downstream breaker opening, relay overshoot and CT and timing errors.</p>
          <p>{FAULT_MODEL_NOTE}</p>
        </footer>
      </div>
    </div>
  );
}

function summarise(doc: DrawingDocument, analysis?: GradingAnalysis): string | undefined {
  if (!analysis) return doc.relays.length ? 'Choose where to put a study fault, or apply a fault on the drawing, to see how the relays grade.' : 'This drawing has no relays.';
  if (analysis.faultCurrentA <= 0) return 'No fault current flows: the fault is on dead plant, so no relay can see it.';
  const first = analysis.firstToOperate;
  if (!first) return `No relay operates for this fault (${formatAmps(analysis.faultCurrentA)}): it is below every setting, and would stay on until something else clears it.`;
  const nearest: GradingRelay | undefined = analysis.relays[0];
  const breaker = nameOf(doc, first.breakerId);
  if (analysis.discriminates) return `${first.relay.name} clears the fault in ${seconds(first.timing?.operatingTimeMs)} by opening ${breaker}. Everything else stays on: the relays discriminate.`;
  if (nearest && first.relay.id !== nearest.relay.id) return `${first.relay.name} operates first and opens ${breaker}, disconnecting more than the faulted circuit: discrimination is lost.`;
  return `${first.relay.name} clears the fault in ${seconds(first.timing?.operatingTimeMs)} by opening ${breaker}, but the grading margin behind it is too small.`;
}
