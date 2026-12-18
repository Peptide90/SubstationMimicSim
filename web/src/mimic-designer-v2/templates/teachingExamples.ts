import { busbar, conductor, createBaseDocument, fault, feederChain, hotJoint, idmtRelay, protection, relay, symbol, type DrawingTemplate } from './factory';
import { SWITCH_TERMINAL_SPAN } from '../symbols/library';
import type { ConductorPath, Phase } from '../drawing/model';

const phaseConductor = (path: ConductorPath, phase: Phase): ConductorPath => ({
  ...path,
  phaseApplicability: [phase],
  phaseMode: 'single-phase',
  connectionPoints: path.connectionPoints.map((point) => ({ ...point }))
});

export const teachingExamples: DrawingTemplate[] = [
  {
    id: 'example-normal-energisation',
    name: 'Example: normal energisation',
    description: 'Closed radial feeder with source power entered for immediate live tracing.',
    category: 'example',
    tags: ['energisation', 'normal'],
    voltageLevels: [132],
    create: () => {
      const feederSymbols = (prefix: string, y: number, label: string, closed: boolean) => [
        symbol(`${prefix}-source`, 'source', 80, y, `${label} SRC`, 132),
        symbol(`${prefix}-vt`, 'vt', 180, y + 95, `${label} VT`, 132),
        symbol(`${prefix}-es1`, 'earth-switch', 280, y + 90, `${label} ES1`, 132),
        symbol(`${prefix}-ds1`, 'disconnector', 380, y, `${label} DS1`, 132, 0, { operation: { switchState: 'closed' } }),
        symbol(`${prefix}-cb`, 'circuit-breaker', 540, y, `${label} CB`, 132, 0, { operation: { switchState: closed ? 'closed' : 'open' } }),
        symbol(`${prefix}-ct`, 'ct', 680, y, `${label} CT`, 132),
        symbol(`${prefix}-ds2`, 'disconnector', 820, y, `${label} DS2`, 132, 0, { operation: { switchState: 'closed' } }),
        symbol(`${prefix}-es2`, 'earth-switch', 920, y + 90, `${label} ES2`, 132)
      ];
      const feederConductors = (prefix: string, y: number) => [
        conductor(`${prefix}-source-vt`, [{ x: 120, y }, { x: 180, y }, { x: 280, y }, { x: 350, y }], 132, 'overhead-line'),
        conductor(`${prefix}-vt-tap`, [{ x: 180, y }, { x: 180, y: y + 75 }], 132, 'overhead-line'),
        conductor(`${prefix}-es1-tap`, [{ x: 280, y }, { x: 280, y: y + 90 }], 132, 'overhead-line'),
        conductor(`${prefix}-ds1-cb`, [{ x: 380 + SWITCH_TERMINAL_SPAN, y }, { x: 540 - SWITCH_TERMINAL_SPAN, y }], 132, 'overhead-line'),
        conductor(`${prefix}-cb-ct`, [{ x: 540 + SWITCH_TERMINAL_SPAN, y }, { x: 680 - 20, y }], 132, 'overhead-line'),
        conductor(`${prefix}-ct-ds2`, [{ x: 680 + 20, y }, { x: 820 - SWITCH_TERMINAL_SPAN, y }], 132, 'overhead-line'),
        conductor(`${prefix}-to-main-bus`, [{ x: 820 + SWITCH_TERMINAL_SPAN, y }, { x: 980, y }], 132, 'overhead-line'),
        conductor(`${prefix}-es2-tap`, [{ x: 920, y }, { x: 920, y: y + 90 }], 132, 'overhead-line')
      ];
      return createBaseDocument('example-normal-energisation', 'Example: normal energisation', {
        drawingType: 'example',
        tags: ['energisation'],
        voltageLevels: [132],
        objects: {
          symbols: [
            ...feederSymbols('ex-normal', 180, 'F1', true),
            ...feederSymbols('ex-standby', 460, 'F2', false),
            symbol('ex-load', 'load', 1250, 320, 'LOAD LINE', 132)
          ],
          busbars: [
            busbar('ex-main-bus', [{ x: 980, y: 160 }, { x: 980, y: 180 }, { x: 980, y: 320 }, { x: 980, y: 460 }, { x: 980, y: 480 }], 132)
          ],
          conductors: [
            ...feederConductors('ex-normal', 180),
            ...feederConductors('ex-standby', 460),
            conductor('ex-main-bus-load', [{ x: 980, y: 320 }, { x: 1210, y: 320 }], 132, 'overhead-line')
          ],
          labels: [],
          annotations: []
        }
      });
    }
  },
  {
    id: 'example-source-single-busbar',
    name: 'Example: source feeding single busbar',
    description: 'A source feeding a single busbar and two outgoing loads.',
    category: 'example',
    tags: ['source', 'single-busbar'],
    voltageLevels: [132],
    create: () => createBaseDocument('example-source-single-busbar', 'Example: source feeding single busbar', {
      drawingType: 'example',
      tags: ['source', 'single-busbar'],
      voltageLevels: [132],
      objects: {
        symbols: [symbol('ex-sb-src', 'source', 80, 120, 'SRC', 132), symbol('ex-sb-load1', 'load', 280, 220, 'LOAD 1', 132, 90), symbol('ex-sb-load2', 'load', 420, 220, 'LOAD 2', 132, 90)],
        busbars: [
          busbar('ex-sb-bus', [{ x: 120, y: 120 }, { x: 500, y: 120 }], 132),
          busbar('ex-sb-l1', [{ x: 280, y: 120 }, { x: 280, y: 180 }], 132),
          busbar('ex-sb-l2', [{ x: 420, y: 120 }, { x: 420, y: 180 }], 132)
        ],
        conductors: [],
        labels: [],
        annotations: []
      }
    })
  },
  {
    id: 'example-bus-coupler-operation',
    name: 'Example: bus coupler operation',
    description: 'Two busbars with a closed coupler path.',
    category: 'example',
    tags: ['bus-coupler', 'operation'],
    voltageLevels: [275],
    create: () => {
      const couplerX = 340;
      return createBaseDocument('example-bus-coupler-operation', 'Example: bus coupler operation', {
        drawingType: 'example',
        tags: ['bus-coupler', 'operation'],
        voltageLevels: [275],
        objects: {
          symbols: [
            symbol('ex-bc-src', 'source', 80, 110, 'SRC', 275),
            symbol('ex-bc-ds1', 'disconnector', couplerX - 24, 142, 'BC MAIN DS', 275, 90, { operation: { switchState: 'closed' } }),
            symbol('ex-bc-cb', 'circuit-breaker', couplerX, 324, 'BC CB', 275, 90, { operation: { switchState: 'closed' } }),
            symbol('ex-bc-ds2', 'disconnector', couplerX + 24, 232, 'BC RES DS', 275, 90, { operation: { switchState: 'closed' } })
          ],
          busbars: [
            busbar('ex-bc-main', [{ x: 120, y: 110 }, { x: 560, y: 110 }], 275),
            busbar('ex-bc-reserve', [{ x: 120, y: 202 }, { x: 560, y: 202 }], 275),
            busbar('ex-bc-main-selector', [{ x: couplerX - 24, y: 110 }, { x: couplerX - 24, y: 172 }], 275),
            busbar('ex-bc-reserve-selector', [{ x: couplerX + 24, y: 202 }, { x: couplerX + 24, y: 262 }], 275),
            busbar('ex-bc-main-link', [{ x: couplerX - 24, y: 270 }, { x: couplerX, y: 270 }], 275),
            busbar('ex-bc-reserve-link', [{ x: couplerX + 24, y: 270 }, { x: couplerX, y: 270 }], 275),
            busbar('ex-bc-stack', [{ x: couplerX, y: 270 }, { x: couplerX, y: 294 }, { x: couplerX, y: 354 }], 275)
          ],
          conductors: [],
          labels: [],
          annotations: []
        }
      });
    }
  },
  {
    id: 'example-transformer-lv-busbar',
    name: 'Example: transformer feeding LV busbar',
    description: 'HV source through transformer into an LV busbar.',
    category: 'example',
    tags: ['transformer', 'lv-busbar'],
    voltageLevels: [132, 33],
    create: () => createBaseDocument('example-transformer-lv-busbar', 'Example: transformer feeding LV busbar', {
      drawingType: 'example',
      tags: ['transformer', 'lv'],
      voltageLevels: [132, 33],
      objects: {
        symbols: [symbol('ex-tx-src', 'source', 80, 140, '132kV SRC', 132), symbol('ex-tx-cb', 'circuit-breaker', 200, 140, 'HV CB', 132, 0, { operation: { switchState: 'closed' } }), symbol('ex-tx', 'transformer', 310, 140, 'T1', 132), symbol('ex-tx-load', 'load', 500, 140, '33kV LOAD', 33)],
        busbars: [busbar('ex-tx-lv-bus', [{ x: 350, y: 140 }, { x: 460, y: 140 }], 33)],
        conductors: [conductor('ex-tx-hv', [{ x: 120, y: 140 }, { x: 170, y: 140 }, { x: 230, y: 140 }, { x: 270, y: 140 }], 132)],
        labels: [],
        annotations: []
      }
    })
  },
  {
    id: 'example-phase-specific-vt-ct',
    name: 'Example: phase-specific VT/CT',
    description: 'Three-phase drawing with a phase-B VT and phase-A CT.',
    category: 'example',
    tags: ['phase-specific', 'measurement'],
    voltageLevels: [132],
    create: () => {
      const chain = feederChain('ex-phase', 180, 80, 'PH', 132, true);
      chain.symbols = chain.symbols.filter((item) => item.id !== 'ex-phase-vt');
      chain.conductors = chain.conductors.filter((item) => item.id !== 'ex-phase-vt-tap');
      chain.symbols.push(
        symbol('ex-phase-vt-a', 'vt', 1060, 120, 'VT-A', 132, 0, { phaseApplicability: ['A'] }),
        symbol('ex-phase-vt-b', 'vt', 1060, 270, 'VT-B', 132, 0, { phaseApplicability: ['B'] }),
        symbol('ex-phase-vt-c', 'vt', 1060, 420, 'VT-C', 132, 0, { phaseApplicability: ['C'] })
      );
      chain.conductors.push(
        phaseConductor(conductor('ex-phase-vt-a-tap', [{ x: 1060, y: 30 }, { x: 1060, y: 100 }], 132, 'overhead-line'), 'A'),
        phaseConductor(conductor('ex-phase-vt-b-tap', [{ x: 1060, y: 180 }, { x: 1060, y: 250 }], 132, 'overhead-line'), 'B'),
        phaseConductor(conductor('ex-phase-vt-c-tap', [{ x: 1060, y: 330 }, { x: 1060, y: 400 }], 132, 'overhead-line'), 'C')
      );
      return createBaseDocument('example-phase-specific-vt-ct', 'Example: phase-specific VT/CT', { drawingType: 'example', activeView: 'three-phase', tags: ['phase-specific', 'measurement'], voltageLevels: [132], objects: { symbols: chain.symbols, busbars: chain.busbars, conductors: chain.conductors, labels: [], annotations: [] } });
    }
  },
  ...(['A-E', 'A-B'] as const).map((faultType) => ({
    id: `example-${faultType === 'A-E' ? 'phase-earth' : 'phase-phase'}-fault`,
    name: `Example: ${faultType === 'A-E' ? 'phase-to-earth fault' : 'phase-to-phase fault'}`,
    description: `Radial feeder with an active ${faultType} fault on the busbar.`,
    category: 'example' as const,
    tags: ['fault', faultType],
    voltageLevels: [132],
    create: () => {
      const chain = feederChain(`ex-${faultType.toLowerCase()}`, 180, 80, 'FLT', 132, true);
      return createBaseDocument(`example-${faultType === 'A-E' ? 'phase-earth' : 'phase-phase'}-fault`, `Example: ${faultType} fault`, { drawingType: 'example', tags: ['fault'], voltageLevels: [132], objects: { symbols: chain.symbols, busbars: chain.busbars, conductors: chain.conductors, labels: [], annotations: [] }, faults: [fault('ex-fault-1', chain.busbars[0].id, faultType, { x: 360, y: 180 })] });
    }
  })),
  {
    id: 'example-hot-joint-thermal',
    name: 'Example: hot joint / thermal diagnostic',
    description: 'Radial feeder with an active hot joint on phase B.',
    category: 'example',
    tags: ['thermal', 'hot-joint'],
    voltageLevels: [132],
    create: () => {
      const chain = feederChain('ex-hot', 180, 80, 'HOT', 132, true);
      return createBaseDocument('example-hot-joint-thermal', 'Example: hot joint / thermal diagnostic', { drawingType: 'example', tags: ['thermal'], voltageLevels: [132], objects: { symbols: chain.symbols, busbars: chain.busbars, conductors: chain.conductors, labels: [], annotations: [] }, hotJoints: [hotJoint('ex-hot-joint-1', chain.busbars[0].id)] });
    }
  },
  ...(['overcurrent', 'earth-fault'] as const).map((relayType) => ({
    id: `example-${relayType}-trip`,
    name: `Example: ${relayType === 'overcurrent' ? 'overcurrent trip' : 'earth fault trip'}`,
    description: `Protection zone and ${relayType} relay configured to trip the feeder breaker.`,
    category: 'example' as const,
    tags: ['protection', relayType],
    voltageLevels: [132],
    create: () => {
      const chain = feederChain(`ex-${relayType}`, 180, 80, 'PROT', 132, true);
      const assigned = chain.symbols.map((item) => item.id).concat(chain.busbars.map((item) => item.id), chain.conductors.map((item) => item.id));
      const zoneId = `ex-${relayType}-zone`;
      return createBaseDocument(`example-${relayType}-trip`, `Example: ${relayType} trip`, {
        drawingType: 'example',
        tags: ['protection'],
        voltageLevels: [132],
        objects: { symbols: chain.symbols, busbars: chain.busbars, conductors: chain.conductors, labels: [], annotations: [] },
        protectionZones: [{ id: zoneId, name: 'Feeder protection zone', assignedObjectIds: assigned, ctInputIds: [`ex-${relayType}-ct`], vtInputIds: [], vertices: [{ x: 110, y: 70 }, { x: 1220, y: 70 }, { x: 1220, y: 430 }, { x: 110, y: 430 }], color: '#22c55e', visible: true }],
        relays: [relay(`ex-${relayType}-relay`, relayType === 'overcurrent' ? 'OC Relay' : 'EF Relay', relayType, zoneId, `ex-${relayType}-cb`)],
        protection: [protection(`ex-${relayType}-element`, relayType, chain.busbars[0].id, `ex-${relayType}-cb`)]
      });
    }
  })),
  {
    id: 'example-breaker-fail-backup',
    name: 'Example: breaker fail / backup trip',
    description: 'Relay configuration includes breaker fail and backup target metadata.',
    category: 'example',
    tags: ['protection', 'breaker-fail'],
    voltageLevels: [132],
    create: () => {
      const chain = feederChain('ex-bf', 180, 80, 'BF', 132, true);
      const backup = symbol('ex-bf-backup-cb', 'circuit-breaker', 20, 180, 'BACKUP CB', 132, 0, { operation: { switchState: 'closed' } });
      const zoneId = 'ex-bf-zone';
      return createBaseDocument('example-breaker-fail-backup', 'Example: breaker fail / backup trip', {
        drawingType: 'example',
        tags: ['protection', 'breaker-fail'],
        voltageLevels: [132],
        objects: { symbols: [backup, ...chain.symbols], busbars: chain.busbars, conductors: chain.conductors, labels: [], annotations: [] },
        protectionZones: [{ id: zoneId, name: 'Breaker fail zone', assignedObjectIds: chain.symbols.map((item) => item.id), ctInputIds: ['ex-bf-ct'], vtInputIds: [], vertices: [{ x: 70, y: 70 }, { x: 1220, y: 70 }, { x: 1220, y: 430 }, { x: 70, y: 430 }], color: '#ef4444', visible: true }],
        relays: [{ ...relay('ex-bf-relay', 'BF Relay', 'overcurrent', zoneId, 'ex-bf-cb'), backupTripTargetBreakerIds: ['ex-bf-backup-cb'], breakerFailEnabled: true }]
      });
    }
  },
  {
    id: 'example-graded-feeders',
    name: 'Example: graded overcurrent relays',
    description: 'A 33 kV incomer and an outgoing feeder, each with IDMT overcurrent and earth fault relays. Fault the far end of the line and check how they grade.',
    category: 'example',
    tags: ['protection', 'grading', 'idmt'],
    voltageLevels: [33],
    create: () => {
      const y = 200;
      const kv = 33;
      return createBaseDocument('example-graded-feeders', 'Example: graded overcurrent relays', {
        drawingType: 'example',
        tags: ['protection', 'grading'],
        voltageLevels: [kv],
        objects: {
          symbols: [
            symbol('ex-gr-src', 'source', 80, y, 'GRID 33kV', kv, 0, { engineering: { faultLevelMva: 1000 }, powerFlow: { mw: 12, mvar: 4, voltageKv: kv, direction: 'forward' } }),
            symbol('ex-gr-inc-cb', 'circuit-breaker', 240, y, 'INC CB', kv, 0, { operation: { switchState: 'closed' } }),
            symbol('ex-gr-inc-ct', 'ct', 360, y, 'INC CT', kv, 0, { engineering: { ctPolarity: 'P1-left', ctRatio: '800/1' } }),
            symbol('ex-gr-fdr-cb', 'circuit-breaker', 640, y, 'FDR CB', kv, 0, { operation: { switchState: 'closed' } }),
            symbol('ex-gr-fdr-ct', 'ct', 760, y, 'FDR CT', kv, 0, { engineering: { ctPolarity: 'P1-left', ctRatio: '400/1' } }),
            symbol('ex-gr-load', 'load', 1200, y, 'REMOTE LOAD', kv)
          ],
          busbars: [
            { ...busbar('ex-gr-bus', [{ x: 440, y }, { x: 560, y }], kv), label: { text: '33kV BUS', autoGenerated: false, manualOverride: true } },
            { ...busbar('ex-gr-remote-bus', [{ x: 1060, y }, { x: 1160, y }], kv), label: { text: 'REMOTE BUS', autoGenerated: false, manualOverride: true } }
          ],
          conductors: [
            conductor('ex-gr-src-inc', [{ x: 120, y }, { x: 200, y }], kv, 'cable'),
            conductor('ex-gr-inc-ct', [{ x: 280, y }, { x: 340, y }], kv, 'cable'),
            conductor('ex-gr-inc-bus', [{ x: 380, y }, { x: 440, y }], kv, 'cable'),
            conductor('ex-gr-bus-fdr', [{ x: 560, y }, { x: 600, y }], kv, 'cable'),
            conductor('ex-gr-fdr-ct', [{ x: 680, y }, { x: 740, y }], kv, 'cable'),
            { ...conductor('ex-gr-line', [{ x: 780, y }, { x: 1060, y }], kv, 'overhead-line'), powerFlow: { impedanceOhms: 3 }, label: { text: 'FDR LINE', autoGenerated: false, manualOverride: true } }
          ],
          labels: [],
          annotations: []
        },
        relays: [
          idmtRelay('ex-gr-inc-relay', 'INC 51/51N', 'ex-gr-inc-ct', '800/1', 'ex-gr-inc-cb', { phaseA: 800, earthA: 160, tms: 0.1 }),
          idmtRelay('ex-gr-fdr-relay', 'FDR 51/51N', 'ex-gr-fdr-ct', '400/1', 'ex-gr-fdr-cb', { phaseA: 400, earthA: 80, tms: 0.1 })
        ]
      });
    }
  },
  {
    id: 'example-transformer-intertrip',
    name: 'Example: transformer intertrip and lockout',
    description: 'A 132/33 kV transformer fed from a remote substation. Its differential protection trips the local LV breaker with lockout and intertrips the remote HV breaker over a signalling channel; an IDMT relay at the remote end backs it up.',
    category: 'example',
    tags: ['protection', 'intertrip', 'lockout', 'transformer'],
    voltageLevels: [132, 33],
    create: () => {
      const y = 200;
      const zoneId = 'ex-it-zone';
      const transformerZone = ['ex-it-cable', 'ex-it-tx', 'ex-it-tx-lv'];
      return createBaseDocument('example-transformer-intertrip', 'Example: transformer intertrip and lockout', {
        drawingType: 'example',
        tags: ['protection', 'intertrip'],
        voltageLevels: [132, 33],
        objects: {
          symbols: [
            symbol('ex-it-src', 'source', 80, y, 'REMOTE GRID', 132),
            symbol('ex-it-hv-cb', 'circuit-breaker', 240, y, 'REMOTE HV CB', 132, 0, { operation: { switchState: 'closed' } }),
            symbol('ex-it-hv-ct', 'ct', 320, y, 'HV CT', 132, 0, { engineering: { ctPolarity: 'P1-left', ctRatio: '400/1' } }),
            symbol('ex-it-tx', 'transformer', 480, y, 'T1 132/33kV', 132, 0, { engineering: { transformerPolarity: 'hv-left', hasTertiary: false, transformerExpansion: 'single-symbol', ratingMva: 60, impedancePercent: 12 } }),
            symbol('ex-it-lv-cb', 'circuit-breaker', 640, y, 'T1 LV CB', 33, 0, { operation: { switchState: 'closed' } }),
            symbol('ex-it-load', 'load', 880, y, '33kV LOAD', 33)
          ],
          busbars: [{ ...busbar('ex-it-lv-bus', [{ x: 740, y }, { x: 840, y }], 33), label: { text: '33kV BUS', autoGenerated: false, manualOverride: true } }],
          conductors: [
            conductor('ex-it-src-cb', [{ x: 120, y }, { x: 200, y }], 132, 'overhead-line'),
            conductor('ex-it-cb-ct', [{ x: 280, y }, { x: 300, y }], 132, 'cable'),
            { ...conductor('ex-it-cable', [{ x: 340, y }, { x: 440, y }], 132, 'cable'), powerFlow: { impedanceOhms: 2 }, label: { text: 'T1 HV CABLE', autoGenerated: false, manualOverride: true } },
            conductor('ex-it-tx-lv', [{ x: 520, y }, { x: 600, y }], 33, 'cable'),
            conductor('ex-it-lv-bus-link', [{ x: 680, y }, { x: 740, y }], 33, 'cable')
          ],
          labels: [],
          annotations: []
        },
        protectionZones: [{ id: zoneId, name: 'T1 differential zone', assignedObjectIds: transformerZone, ctInputIds: [], vtInputIds: [], vertices: [{ x: 330, y: 130 }, { x: 610, y: 130 }, { x: 610, y: 270 }, { x: 330, y: 270 }], color: '#a855f7', visible: true }],
        relays: [
          {
            id: 'ex-it-87t', name: 'T1 87T', zoneId, role: 'transformer-protection', type: 'overcurrent', enabled: true, phases: ['A', 'B', 'C'],
            pickupCurrentA: 0, timeDelayMs: 0, directional: false, tripTargetBreakerIds: ['ex-it-lv-cb'], backupTripTargetBreakerIds: [], breakerFailEnabled: false, breakerFailDelayMs: 200, state: 'idle',
            functions: [{ id: 'ex-it-87t-fn', type: 'differential', enabled: true, timeDelayMs: 0, instantaneous: true, phases: ['A', 'B', 'C'], requiredInputType: 'differential-current', logic: 'differential-between-inputs', state: 'inactive' }],
            outputActions: [
              { id: 'ex-it-87t-lv', targetType: 'circuit-breaker', targetObjectId: 'ex-it-lv-cb', action: 'apply-lockout' },
              { id: 'ex-it-87t-hv', targetType: 'intertrip-target', targetObjectId: 'ex-it-hv-cb', action: 'trip-open-breaker' }
            ]
          },
          idmtRelay('ex-it-hv-51', 'REMOTE 51 backup', 'ex-it-hv-ct', '400/1', 'ex-it-hv-cb', { phaseA: 400, earthA: 100, tms: 0.3 })
        ]
      });
    }
  },
  {
    id: 'example-blocked-busbar',
    name: 'Example: blocked busbar protection',
    description: 'The graded 33 kV board with a fast incomer element blocked by the feeder relay: busbar faults clear in 0.1 s, feeder faults are left to the feeder.',
    category: 'example',
    tags: ['protection', 'blocking', 'busbar'],
    voltageLevels: [33],
    create: () => {
      const doc = teachingExamples.find((item) => item.id === 'example-graded-feeders')!.create();
      return {
        ...doc,
        id: 'example-blocked-busbar',
        name: 'Example: blocked busbar protection',
        relays: doc.relays.map((relay) => relay.id !== 'ex-gr-inc-relay' ? relay : {
          ...relay,
          functions: [
            ...(relay.functions ?? []),
            { id: 'ex-gr-inc-relay-fn-50bb', type: 'overcurrent', enabled: true, pickupThreshold: 2000, timeDelayMs: 100, instantaneous: false, curve: 'DT', phases: ['A', 'B', 'C'], requiredInputType: 'current', logic: 'any-phase', state: 'inactive', blockedByRelayIds: ['ex-gr-fdr-relay'] }
          ]
        })
      };
    }
  }
];
