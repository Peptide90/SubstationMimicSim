import type { DrawingDocument, FaultMetadata, ScenarioDefinition, SecondaryCircuit } from '../drawing/model';
import { builtInExamples, builtInTemplates } from '../templates';
import { createScenarioFromDrawing, makeScenarioEvent, type ScenarioPackage } from './packageScenario';
import { portedScenarioPackages } from './portedChallenges';
import { INTERLOCK_MCB_ID, STATION_DC_SUPPLY_ID } from '../secondary/ladder';
/**
 * F1 ES2's permissive wired to the wrong disconnector: it watches DS1 instead of
 * DS2, so with the breaker and DS1 open it lets the line be earthed with DS2
 * still closed — and nothing then stops DS1 being closed back onto that earth.
 */
const MISWIRED_ES2_INTERLOCK: SecondaryCircuit = {
  id: 'radial-es2-interlock',
  name: 'F1 ES2 interlock',
  kind: 'interlock',
  objectId: 'radial-es2',
  mcbId: INTERLOCK_MCB_ID,
  generated: false,
  rungs: [
    {
      id: 'radial-es2-interlock-main',
      contacts: [
        { id: 'radial-es2-il-aux-radial-ds1', source: { kind: 'plant-aux', objectId: 'radial-ds1', contact: 'b' } },
        { id: 'radial-es2-il-vt-radial-vt', source: { kind: 'voltage-absent', vtId: 'radial-vt' } }
      ],
      coil: { kind: 'interlock-permissive', objectId: 'radial-es2' }
    },
    {
      id: 'radial-es2-interlock-override',
      contacts: [{ id: 'radial-es2-il-override', source: { kind: 'interlock-override', objectId: 'radial-es2' } }],
      coil: { kind: 'interlock-permissive', objectId: 'radial-es2' }
    }
  ]
};


const now = () => new Date().toISOString();

export const builtInScenarioPackages: ScenarioPackage[] = [
  scenarioFromExample('template-simple-radial-feeder', {
    name: 'Junior: switch on a simple circuit',
    description: 'A friendly first lesson about electricity flowing through a safe closed path.',
    mode: 'lesson',
    difficulty: 'intro',
    tags: ['junior', 'power-flow', 'safety'],
    minTier: 'Junior',
    maxTier: 'Junior',
    recommendedTier: 'Junior',
    learningObjectives: ['See electricity flow when a safe switch path is closed.', 'Use a breaker to stop the flow.'],
    explanationVariants: {
      Junior: 'Electricity flows when there is a complete safe path from the supply to the load.'
    },
    initialSwitchStates: { 'radial-ds1': 'closed', 'radial-cb': 'open', 'radial-ds2': 'closed', 'radial-es1': 'open', 'radial-es2': 'open' },
    teachingSteps: [{ id: 'close-cb', title: 'Close the breaker', body: 'Close F1 CB to complete the safe path from source to line.', targetObjectId: 'radial-cb', waitFor: 'correct-state', expectedState: 'closed' }],
    objectives: [{ id: 'junior-flow', text: 'Make electricity flow safely to the load', type: 'restore-supply-to-load', targetObjectId: 'radial-load', targetState: 'live', hint: 'Try closing the breaker so the electricity has a safe path.' }]
  }),
  scenarioFromExample('example-normal-energisation', {
    name: 'Basic feeder energisation',
    description: 'Transfer supply from feeder 1 to feeder 2 by opening one circuit and closing the other.',
    difficulty: 'intro',
    tags: ['energisation', 'basic'],
    minTier: 'Student',
    recommendedTier: 'Student',
    supportedTiers: ['Student', 'Apprentice', 'Engineer', 'Commissioning Engineer'],
    initialSwitchStates: { 'ex-normal-ds1': 'closed', 'ex-normal-cb': 'closed', 'ex-normal-ds2': 'closed', 'ex-normal-es1': 'open', 'ex-normal-es2': 'open', 'ex-standby-ds1': 'closed', 'ex-standby-cb': 'open', 'ex-standby-ds2': 'closed', 'ex-standby-es1': 'open', 'ex-standby-es2': 'open' },
    teachingSteps: [
      { id: 'open-feeder-1', title: 'Open feeder 1', body: 'Open F1 CB so the first circuit is no longer carrying the supply.', targetObjectId: 'ex-normal-cb', waitFor: 'correct-state', expectedState: 'open' },
      { id: 'close-feeder-2', title: 'Close feeder 2', body: 'Close F2 CB to energise the standby circuit.', targetObjectId: 'ex-standby-cb', waitFor: 'correct-state', expectedState: 'closed' }
    ],
    objectives: [
      { id: 'open-f1', text: 'Open feeder 1 circuit breaker', type: 'operate-switchgear', targetObjectId: 'ex-normal-cb', targetState: 'open', hint: 'Use the F1 CB to interrupt the first path.' },
      { id: 'close-f2', text: 'Close feeder 2 circuit breaker', type: 'operate-switchgear', targetObjectId: 'ex-standby-cb', targetState: 'closed', hint: 'The F2 disconnectors are already ready, close the F2 CB.' },
      { id: 'energise-f2', text: 'Supply the load from feeder 2', type: 'restore-supply-to-load', targetObjectId: 'ex-load', targetState: 'live', hint: 'Trace the source through F2 DS1, CB and DS2 onto the main bar.' }
    ]
  }),
  scenarioFromExample('template-simple-radial-feeder', {
    name: 'Do not open disconnector on load',
    description: 'Teach that load current should be interrupted by a breaker, not a disconnector.',
    mode: 'challenge',
    difficulty: 'standard',
    tags: ['switching', 'disconnector'],
    minTier: 'Apprentice',
    recommendedTier: 'Apprentice',
    objectives: [
      { id: 'open-cb', text: 'Open the circuit breaker before operating disconnectors', type: 'operate-switchgear', targetObjectId: 'radial-cb', targetState: 'open', hint: 'Use the CB to interrupt load current first.' },
      { id: 'avoid-ds-load', text: 'Avoid operating a disconnector under load', type: 'avoid-disconnector-under-load', targetObjectId: 'radial-ds1', hint: 'Disconnector operation under load counts as a wrong operation.' }
    ],
    failureRules: { maxWrongOperations: 0, requireNoLiveEarthConflict: true }
  }),
  scenarioFromExample('template-simple-radial-feeder', {
    name: 'Earth switch interlock lesson',
    description: 'Isolate before closing an earth switch.',
    difficulty: 'standard',
    tags: ['earthing', 'interlock'],
    minTier: 'Apprentice',
    recommendedTier: 'Apprentice',
    teachingSteps: [
      { id: 'try-live-earth', title: 'What interlocks prevent', body: 'First try closing F1 ES2 while the line is live. The interlock refuses it and names what held it: F1 DS2 closed and the VT still showing voltage. Protect › Interlocking shows the same rung.', targetObjectId: 'radial-es2', waitFor: 'manual' },
      { id: 'open-cb', title: 'Break the load with the breaker', body: 'Open F1 CB. Only a breaker may break load current.', targetObjectId: 'radial-cb', waitFor: 'correct-state', expectedState: 'open' },
      { id: 'open-ds2', title: 'Isolate with the disconnector', body: 'Open F1 DS2. The line is now isolated, and the VT shows it dead.', targetObjectId: 'radial-ds2', waitFor: 'correct-state', expectedState: 'open' },
      { id: 'close-earth', title: 'Apply the line earth', body: 'Now close F1 ES2. Both conditions on its interlock are made.', targetObjectId: 'radial-es2', waitFor: 'correct-state', expectedState: 'closed' }
    ],
    objectives: [
      { id: 'open-cb', text: 'Open the circuit breaker', type: 'operate-switchgear', targetObjectId: 'radial-cb', targetState: 'open' },
      { id: 'open-ds2', text: 'Open the line disconnector', type: 'operate-switchgear', targetObjectId: 'radial-ds2', targetState: 'open' },
      { id: 'close-es2', text: 'Close the line earth switch after isolation', type: 'operate-switchgear', targetObjectId: 'radial-es2', targetState: 'closed' },
      { id: 'no-live-earth', text: 'Maintain no live-earth conflict', type: 'maintain-no-live-earth-conflict', targetObjectId: 'radial-es2', hint: 'Do not close the earth switch onto a live busbar.' }
    ],
    successRules: { requireNoLiveEarthConflict: true },
    failureRules: { requireNoLiveEarthConflict: true, requireNoDamagedEquipment: true }
  }),
  scenarioFromExample('template-simple-radial-feeder', {
    name: 'Find the faulty interlock',
    description: 'The line earth switch interlock was rewired during a project. Find what is wrong on the interlocking sheet, then earth the line safely anyway.',
    difficulty: 'advanced',
    tags: ['earthing', 'interlock', 'secondary'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    workspace: 'protect',
    teachingSteps: [
      { id: 'read-sheet', title: 'Check the interlocking', body: 'Open Protect › Interlocking. For each earth switch, ask: which disconnectors bound the section it earths? Its permissive must need every one of them open. Select the permissive coil that is wrong and report it.', targetObjectId: 'radial-es2', waitFor: 'objective-complete', objectiveId: 'find-miswire' },
      { id: 'isolate', title: 'Do not trust the faulty interlock', body: 'Earth the line as the plant needs, not as the interlock allows: open F1 CB and F1 DS2. The faulty permissive still waits on F1 DS1, so open that too rather than defeating the interlock. Then close F1 ES2.', targetObjectId: 'radial-ds2', waitFor: 'correct-state', expectedState: 'open' },
      { id: 'earth', title: 'Apply the line earth', body: 'Close F1 ES2.', targetObjectId: 'radial-es2', waitFor: 'correct-state', expectedState: 'closed' }
    ],
    objectives: [
      { id: 'find-miswire', text: 'Report the earth switch whose interlock is miswired', type: 'identify-faulty-interlock', targetObjectId: 'radial-es2', hint: 'F1 ES2 earths the line beyond F1 DS2, but its permissive watches F1 DS1.' },
      { id: 'open-cb', text: 'Open the circuit breaker', type: 'operate-switchgear', targetObjectId: 'radial-cb', targetState: 'open' },
      { id: 'open-ds2', text: 'Open the line disconnector', type: 'operate-switchgear', targetObjectId: 'radial-ds2', targetState: 'open' },
      { id: 'close-es2', text: 'Close the line earth switch', type: 'operate-switchgear', targetObjectId: 'radial-es2', targetState: 'closed' }
    ],
    successRules: { requireNoLiveEarthConflict: true },
    failureRules: { requireNoLiveEarthConflict: true, requireNoDamagedEquipment: true, maxWrongOperations: 0 }
  }, { secondary: { supplies: [], mcbs: [], switches: [], circuits: [MISWIRED_ES2_INTERLOCK] } }),
  scenarioFromExample('example-earth-fault-trip', {
    name: 'The breaker that did not trip',
    description: 'An earth fault, a relay that has tripped, and a breaker that is still closed. Find out why from the control room and the trip circuit, and put it right.',
    difficulty: 'advanced',
    tags: ['protection', 'trip-circuit', 'secondary'],
    minTier: 'Apprentice',
    recommendedTier: 'Apprentice',
    workspace: 'operate',
    restrictions: { disableDrawingTools: true, disablePlacement: true, disableDelete: true, disableInspectorEditing: true, operateView: 'control-room' },
    faults: [{ ...fault('lesson-ftt-fault', 'ex-earth-fault-ct-ds2', 'A-E'), active: true }],
    teachingSteps: [
      { id: 'what-happened', title: 'Read the alarms', body: 'There is an earth fault on the feeder. The EF relay has tripped, yet PROT CB is still closed. The alarm list has a standing alarm that says why the trip could not reach the breaker.', targetObjectId: 'ex-earth-fault-cb', waitFor: 'manual' },
      { id: 'put-right', title: 'Find it on the trip circuit', body: 'Open Protect › the PROT CB trip & close sheet. Trace the trip rung from the relay contact to the trip coil, find what holds it dead, and put it right. The relay is still tripped, so the breaker opens the moment the circuit is healthy.', targetObjectId: 'ex-earth-fault-cb', waitFor: 'correct-state', expectedState: 'open' }
    ],
    objectives: [
      { id: 'relay-tripped', text: 'See the relay trip on the fault', type: 'explain-protection-trip' },
      { id: 'cb-open', text: 'Get the breaker to clear the fault', type: 'operate-switchgear', targetObjectId: 'ex-earth-fault-cb', targetState: 'open', hint: 'The trip supply MCB for PROT CB is off: TCS is in alarm.' }
    ],
    successRules: {},
    failureRules: { requireNoDamagedEquipment: true }
  }, { secondary: { supplies: [], mcbs: [{ id: 'ex-earth-fault-cb-trip-mcb', name: 'PROT CB trip supply MCB', supplyId: STATION_DC_SUPPLY_ID, closed: false }], switches: [], circuits: [] } }),
  scenarioFromExample('example-graded-feeders', {
    name: 'Grade the incomer',
    description: 'A 33 kV incomer and feeder have the same relay settings, so a fault on the line could trip the whole board. Regrade the incomer so the feeder clears line faults on its own, without making busbar faults slow to clear.',
    difficulty: 'advanced',
    tags: ['protection', 'grading', 'idmt'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    workspace: 'protect',
    restrictions: { disableDrawingTools: true, disablePlacement: true, disableDelete: true, disableInspectorEditing: true },
    teachingSteps: [
      { id: 'look', title: 'Read the grading sheet', body: 'Open Protect › Time–current grading and put a study fault on REMOTE BUS, at the far end of the line. Both relays see the fault. The feeder relay is nearest, so it must operate first — and the incomer must wait at least 0.3 s longer, in case the feeder breaker is slow.', waitFor: 'manual' },
      { id: 'phase', title: 'Grade the overcurrent elements', body: 'Raise the incomer 51 TMS until the margin for a three-phase line-end fault is at least 0.3 s.', waitFor: 'objective-complete', objectiveId: 'grade-phase' },
      { id: 'earth', title: 'Grade the earth fault elements', body: 'Now study a phase-to-earth fault at the same place. The earth fault elements both sit on the flat part of their curves, so they operate together. Raise the incomer 51N TMS until they grade.', waitFor: 'objective-complete', objectiveId: 'grade-earth' },
      { id: 'busbar', title: 'Do not overdo it', body: 'A slower incomer also clears its own busbar faults more slowly, and they are the heaviest. Study faults on the 33 kV busbar: the incomer must still clear them within 1 s.', waitFor: 'objective-complete', objectiveId: 'busbar-earth' }
    ],
    objectives: [
      { id: 'grade-phase', text: 'Grade the overcurrent relays for a three-phase fault at the end of the line', type: 'achieve-grading', targetObjectId: 'ex-gr-remote-bus', faultType: 'A-B-C', hint: 'The feeder relay takes about 0.28 s; the incomer needs at least 0.58 s. Try an incomer 51 TMS of 0.15–0.25.' },
      { id: 'grade-earth', text: 'Grade the earth fault relays for a phase-to-earth fault at the end of the line', type: 'achieve-grading', targetObjectId: 'ex-gr-remote-bus', faultType: 'A-E', hint: 'Both 51N elements see over 20× setting, where the curve is flat: about 2.27 s × TMS. The incomer 51N needs a TMS of about 0.25 or more.' },
      { id: 'busbar-phase', text: 'Clear a three-phase busbar fault within 1 s', type: 'achieve-grading', targetObjectId: 'ex-gr-bus', faultType: 'A-B-C', maxClearanceMs: 1000, hint: 'At the busbar the incomer sees over 20× setting: 2.27 s × TMS. Keep its 51 TMS under 0.44.' },
      { id: 'busbar-earth', text: 'Clear a phase-to-earth busbar fault within 1 s', type: 'achieve-grading', targetObjectId: 'ex-gr-bus', faultType: 'A-E', maxClearanceMs: 1000, hint: 'Keep the incomer 51N TMS under 0.44.' }
    ],
    successRules: {},
    failureRules: {}
  }),
  scenarioFromExample('example-graded-feeders', {
    name: 'Injection test without tripping the feeder',
    description: 'Prove the feeder relay operates on its curve with a secondary injection test, while the feeder stays in service — then put the protection back.',
    difficulty: 'advanced',
    tags: ['protection', 'commissioning', 'injection'],
    minTier: 'Engineer',
    recommendedTier: 'Commissioning Engineer',
    workspace: 'protect',
    restrictions: { disableDrawingTools: true, disablePlacement: true, disableDelete: true, disableInspectorEditing: true },
    teachingSteps: [
      { id: 'isolate', title: 'Isolate the trips', body: 'Open Protect › Time–current grading. In Commissioning, pull the FDR 51/51N trip test links first: with them in, the injected relay would trip FDR CB and take the feeder off.', waitFor: 'manual' },
      { id: 'inject', title: 'Inject', body: 'Inject 5 A three-phase into FDR 51/51N. On its 400/1 CT that is 2000 A primary, five times its 400 A setting; the standard inverse curve at TMS 0.1 gives 0.43 s. Check the result against the expected time.', waitFor: 'objective-complete', objectiveId: 'inject' },
      { id: 'restore', title: 'Back in service', body: 'Restore the trip test links. The protection is out of service until you do — the control room has had a standing alarm all along.', waitFor: 'objective-complete', objectiveId: 'in-service' }
    ],
    objectives: [
      { id: 'inject', text: 'Time FDR 51/51N with a secondary injection test', type: 'test-relay', targetObjectId: 'ex-gr-fdr-relay', hint: 'Commissioning section on the grading sheet: pull the links, set a current, Inject.' },
      { id: 'in-service', text: 'Return FDR 51/51N to service', type: 'relay-in-service', targetObjectId: 'ex-gr-fdr-relay', requires: ['inject'], hint: 'Restore the trip test links.' }
    ],
    successRules: {},
    failureRules: { requireNoTestTrip: true }
  }),
  scenarioFromExample('example-transformer-intertrip', {
    name: 'The intertrip that did not arrive',
    description: 'A transformer fault. Its differential protection tripped the local breaker and locked it out, but the remote breaker stayed in until backup protection cleared it. Find out why from the alarms and put it right.',
    difficulty: 'advanced',
    tags: ['protection', 'intertrip', 'lockout', 'secondary'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    workspace: 'operate',
    restrictions: { disableDrawingTools: true, disablePlacement: true, disableDelete: true, disableInspectorEditing: true, operateView: 'control-room' },
    faults: [{ ...fault('lesson-it-fault', 'ex-it-tx', 'A-B-C'), phases: ['A', 'B', 'C'], targetPhase: undefined, resistanceOhms: 0, active: true }],
    teachingSteps: [
      { id: 'watch', title: 'Watch the protection', body: 'T1 has an internal fault. 87T trips T1 LV CB at once and locks it out (86). It should also send an intertrip to REMOTE HV CB, at the other end of the cable — watch what happens instead.', targetObjectId: 'ex-it-hv-cb', waitFor: 'correct-state', expectedState: 'open' },
      { id: 'why', title: 'Why was it slow?', body: 'REMOTE HV CB opened late, on its IDMT backup, while T1 was still fed from the grid. Read the alarm list: the intertrip channel had failed. Restore it from Protect › REMOTE HV CB trip & close (the 85 intertrip receive contact).', waitFor: 'objective-complete', objectiveId: 'channel' }
    ],
    objectives: [
      { id: 'tripped', text: 'See the transformer protection operate', type: 'explain-protection-trip', latch: true },
      { id: 'cleared', text: 'Get the remote breaker open, so the fault is no longer fed', type: 'operate-switchgear', targetObjectId: 'ex-it-hv-cb', targetState: 'open' },
      { id: 'channel', text: 'Restore the intertrip channel', type: 'relay-in-service', targetObjectId: 'ex-it-87t', hint: 'Protect › REMOTE HV CB trip & close: select the 85 intertrip receive contact to restore the channel.' }
    ],
    successRules: {},
    failureRules: { requireNoDamagedEquipment: true }
  }, { secondary: { supplies: [], mcbs: [], switches: [], circuits: [], failedChannels: ['ex-it-87t'] } }),
  scenarioFromExample('example-phase-specific-vt-ct', {
    name: 'Single-phase VT fault',
    description: 'Inspect the phase-specific VT and identify the affected phase.',
    difficulty: 'intro',
    tags: ['vt', 'phase-specific'],
    minTier: 'Student',
    recommendedTier: 'Student',
    faults: [{ ...fault('scenario-vt-fault', 'ex-phase-vt-b', 'B-E'), active: true }],
    objectives: [{ id: 'inspect-vt', text: 'Identify the phase-specific VT fault', type: 'identify-faulted-component', targetObjectId: 'ex-phase-vt-b', targetState: 'identified', hint: 'Inspect the three VTs and mark the one whose voltage has collapsed.' }],
    successRules: {},
    failureRules: {}
  }),
  scenarioFromExample('example-phase-earth-fault', {
    name: 'Phase-to-earth fault trip',
    description: 'Use the correct breaker/protection path to clear a phase-earth fault.',
    mode: 'challenge',
    difficulty: 'standard',
    tags: ['fault', 'earth-fault'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    objectives: [{ id: 'clear-pe-fault', text: 'Clear the phase-earth fault', type: 'clear-fault-using-breaker', targetObjectId: 'ex-a-e-bus', hint: 'Open the feeder breaker protecting the faulted section.' }]
  }),
  scenarioFromExample('example-hot-joint-thermal', {
    name: 'Hot joint thermal diagnosis',
    description: 'Use thermal view and inspection to identify a hot joint.',
    difficulty: 'intro',
    tags: ['thermal', 'hot-joint'],
    minTier: 'Apprentice',
    recommendedTier: 'Apprentice',
    objectives: [{ id: 'identify-hot', text: 'Identify the hot joint', type: 'identify-hot-joint', targetObjectId: 'ex-hot-bus', targetState: 'identified', hint: 'Switch to thermal overlay and inspect phase B.' }],
    activeView: 'three-phase',
    successRules: {},
    failureRules: { maxWrongOperations: 3 }
  }),
  scenarioFromExample('example-breaker-fail-backup', {
    name: 'Breaker fail with backup trip',
    description: 'Demonstrate backup trip metadata and breaker fail event sequencing.',
    mode: 'challenge',
    difficulty: 'advanced',
    tags: ['breaker-fail', 'backup-trip'],
    minTier: 'Engineer',
    recommendedTier: 'Commissioning Engineer',
    events: [makeScenarioEvent('breaker-fail', 1000, { targetObjectId: 'ex-bf-cb', message: 'Primary breaker fail condition armed.' }), makeScenarioEvent('relay-pickup-trip', 1800, { message: 'Backup trip expected.' })],
    objectives: [{ id: 'explain-bf', text: 'Explain/inspect protection trip', type: 'explain-protection-trip', targetObjectId: 'ex-bf-cb', hint: 'Inspect relay state and backup trip target.' }]
  }),
  scenarioFromExample('example-bus-coupler-operation', {
    name: 'Bus coupler restoration',
    description: 'Restore supply across the coupler after a source event.',
    mode: 'challenge',
    difficulty: 'standard',
    tags: ['bus-coupler', 'restoration'],
    minTier: 'Engineer',
    recommendedTier: 'Engineer',
    events: [makeScenarioEvent('source-trip', 1000, { targetObjectId: 'ex-bc-src', message: 'Incomer source tripped.' }), makeScenarioEvent('operator-prompt', 1300, { message: 'Restore through the bus coupler path.' })],
    objectives: [{ id: 'restore-coupler', text: 'Restore supply through bus coupler', type: 'energise-target-busbar', targetObjectId: 'ex-bc-reserve', targetState: 'live', hint: 'Use the closed coupler path to re-energise the reserve busbar.' }]
  }),
  scenarioFromExample('template-single-busbar-3-feeders', {
    name: 'Build an accurate feeder bay',
    description: 'Study a correctly spaced single-busbar feeder bay with busbar drops, breaker, CT, line disconnector, earth switch, VT and line end.',
    mode: 'challenge',
    difficulty: 'standard',
    tags: ['build', 'feeder-bay', 'switchgear'],
    minTier: 'Apprentice',
    recommendedTier: 'Apprentice',
    objectives: [
      { id: 'inspect-bay-order', text: 'Identify the bay order from busbar to line end', type: 'operate-switchgear', targetObjectId: 'sb-bay-1-cb', targetState: 'closed', hint: 'A line bay should give enough space for DS, CB, CT, line DS, ES, VT reference, and line end.' },
      { id: 'energise-feeder', text: 'Keep feeder bay 1 energised through the correct switchgear path', type: 'restore-supply-to-load', targetObjectId: 'sb-bay-1-load', targetState: 'live', hint: 'Use the bay switchgear, not a bypass around it.' }
    ]
  }),
  scenarioFromExample('template-single-busbar-transformer-bay', {
    name: 'Build a transformer feeder',
    description: 'Transformer feeder arrangement with HV switchgear, CTs and LV side supply.',
    mode: 'challenge',
    difficulty: 'standard',
    tags: ['build', 'transformer', 'feeder'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    objectives: [
      { id: 'tx-feed', text: 'Energise the transformer feeder through HV switchgear', type: 'restore-supply-to-load', targetObjectId: 'sbt-lv-load', targetState: 'live', hint: 'Trace from the HV busbar through DS, CB, CT and transformer to the LV side.' }
    ]
  }),
  scenarioFromExample('template-double-busbar-bus-section', {
    name: 'On-load main/reserve bar changeover',
    description: 'Practice selector disconnector logic and load transfer between main and reserve busbars without creating an unsafe bypass.',
    mode: 'challenge',
    difficulty: 'advanced',
    tags: ['switching', 'double-busbar', 'changeover'],
    minTier: 'Engineer',
    recommendedTier: 'Engineer',
    objectives: [
      { id: 'avoid-ds-load-changeover', text: 'Avoid opening a disconnector under load during bar changeover', type: 'avoid-disconnector-under-load', targetObjectId: 'template-double-busbar-bus-section-bay-m1-1-main-ds', hint: 'Establish the alternate path before removing the original selector.' },
      { id: 'maintain-segregation', text: 'Maintain voltage segregation and no live-earth conflict', type: 'maintain-no-live-earth-conflict', targetObjectId: 'template-double-busbar-bus-section-main-bus-1', hint: 'Check live and earth indications before every selector operation.' }
    ],
    failureRules: { maxWrongOperations: 1, requireNoLiveEarthConflict: true, requireVoltageSegregation: true }
  }),
  scenarioFromExample('template-ct-vt-metering-protection', {
    name: 'CT and VT roles',
    description: 'Learn why CTs measure current, VTs measure voltage, and protection needs measuring inputs.',
    mode: 'lesson',
    difficulty: 'standard',
    tags: ['ct', 'vt', 'measurement', 'protection'],
    minTier: 'Apprentice',
    recommendedTier: 'Engineer',
    objectives: [
      { id: 'explain-ct-vt', text: 'Inspect CT and VT measuring points', type: 'explain-protection-trip', targetObjectId: 'meter-ct', hint: 'CTs feed current information. VTs feed voltage information.' }
    ]
  }),
  scenarioFromExample('template-basic-fault-protection-teaching', {
    name: 'Protection basics: relay tells breaker',
    description: 'A first protection lesson showing that breakers need relay instructions from measured current/voltage information.',
    mode: 'lesson',
    difficulty: 'standard',
    tags: ['protection', 'relay', 'ct', 'vt'],
    minTier: 'Engineer',
    recommendedTier: 'Engineer',
    objectives: [
      { id: 'relay-trip', text: 'Inspect how protection trips the breaker', type: 'explain-protection-trip', targetObjectId: 'fault-prot-relay', hint: 'The relay watches inputs and sends the trip action to the breaker.' }
    ]
  }),
  // Builder Challenges content, re-authored for this engine.
  ...portedScenarioPackages()
].filter(Boolean) as ScenarioPackage[];

function scenarioFromExample(exampleId: string, patch: Partial<ScenarioDefinition>, docPatch: Partial<DrawingDocument> = {}): ScenarioPackage {
  const template = [...builtInExamples, ...builtInTemplates].find((item) => item.id === exampleId) ?? builtInExamples[0];
  const doc = { ...template.create(), ...docPatch };
  return createScenarioFromDrawing(doc, {
    id: `built-in-${patch.name?.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    ...patch,
    expectedSolution: patch.expectedSolution ?? [{ id: `solution-${Date.now()}`, atMs: 0, action: 'hint', message: patch.objectives?.[0]?.hint ?? 'Follow the objective hints.' }]
  });
}

function fault(id: string, targetObjectId: string, type: FaultMetadata['type']): FaultMetadata {
  return { id, targetObjectId, type, phases: type === 'B-E' ? ['B'] : ['A'], targetPhase: type === 'B-E' ? 'B' : 'A', persistent: true, active: false, createdAt: now(), label: type };
}

