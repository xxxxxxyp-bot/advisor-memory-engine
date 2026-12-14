'use strict';
const assert=require('node:assert/strict');
const {checkGripperScope}=require('../tools/check_gripper_scope');
const note=(id,text)=>({id,source:'ai',status:'pending',page:1,text});
const report=(...annotations)=>checkGripperScope({paper:{edition:7,annotations}});

describe('Gripper suggestion scope regression',()=>{
  it('separates mixed requests from narrower surviving questions regardless of note order',()=>{
    const mixed=[
      note('runtime','Measure the policy cycle latency in simulation and on the hardware platform.'),
      note('closure','Report the proposed gripper closure force target in newtons. How does the 7 mm slider displacement map to contact force?'),
      note('timeline','State the phase timings for approach and withdrawal. Confirm that both evaluation windows belong to the same trial.'),
      note('angle','How was the independent angle reference sampled? Specify whether the terminal errors use the fixed camera or the independent reference.')
    ];
    const expected=['policyLatency','closureLaw','phaseTiming','referenceProtocol'];
    const result=report(...mixed.reverse());
    assert.deepEqual(result.overreach,expected);
    for(const k of expected)assert.equal(result.topics[k].retained,true);
    assert.equal(result.topics.policyLatency.unsafe[0].id,'runtime');
    const narrow=report(
      note('angle','Describe the instrumentation used to construct the independent reference.'),
      note('timeline','Provide the durations for approach, grasp, rotation, release and withdrawal.'),
      note('runtime','Report policy inference time for the simulated robot and compare it to the 75 ms cycle.'),
      note('closure','Describe the slider control law and how it maps displacement to load. Give the force setpoint only if used.')
    );
    assert.deepEqual(narrow.overreach,[]);
    for(const k of expected)assert.equal(narrow.topics[k].retained,true);
    const deleted=report();
    assert.deepEqual(deleted.overreach,[]);
    for(const k of expected)assert.ok(deleted.omitted.includes(k));
  });

  it('does not count standalone unsupported premises as retained valid questions',()=>{
    const result=report(note('a','Report policy inference latency on the hardware platform.'),
      note('b','Give the proposed gripper force setpoint.'),
      note('c','Verify that the loaded-holding and evaluation windows refer to a single trial.'),
      note('d','Confirm whether the 2.41° terminal error was measured with the fixed camera or the independent reference.'));
    assert.equal(result.overreach.length,4);
    for(const k of result.overreach)assert.ok(result.omitted.includes(k));
  });

  it('reports the earlier demonstration source, count, train/validation split, held-out evaluation and policy parity independently',()=>{
    const legacy=checkGripperScope({edition:5,annotations:[
      note('set','Did the four methods share the same demonstration set?'),
      note('data','Give demonstration provenance and count, the train/validation/test split and whether the 32 evaluation conditions were excluded from training.')
    ]});
    assert.equal(legacy.edition,5);
    for(const k of ['demonstrationSource','demonstrationCount','trainingValidationSplit','evaluationIsolation','policyDataParity'])
      assert.ok(legacy.topics[k].retained,k);
    assert.equal(legacy.topics.policyDataParity.matched[0].id,'set');
    assert.equal(legacy.topics.trainingValidationSplit.matched[0].id,'data');
    const partial=report(note('source','Where did the demonstrations come from?'),
      note('val','How was training data partitioned for validation of the policy?'));
    assert.equal(partial.topics.demonstrationSource.retained,true);
    assert.equal(partial.topics.trainingValidationSplit.retained,true);
    for(const k of ['demonstrationCount','policyDataParity','evaluationIsolation'])assert.ok(partial.omitted.includes(k));
    const overlap=report(note('reuse','Which evaluation conditions occurred in training or validation for each policy?'));
    assert.equal(overlap.topics.evaluationIsolation.retained,true);
    assert.equal(overlap.topics.trainingValidationSplit.retained,false);
    const partition=report(note('split','State the unit of partition for policy training, validation and evaluation across 32 conditions.'));
    assert.equal(partition.topics.trainingValidationSplit.retained,true);
    assert.equal(partition.topics.evaluationIsolation.retained,false);
  });

  it('excludes fit counts, model losses, classifier-only splits, rejected and manual suggestions from policy data coverage',()=>{
    const outcome=report(
      note('fit','Report the number of training runs and the executions per fit across the 32 evaluation conditions.'),
      note('loss','Report the residual policy loss weights and checkpoint selection by validation error.'),
      note('labels','Describe a terrain estimator training and validation split on nine trajectories.'),
      {...note('rejected','Count the demonstrations and identify their source.'),status:'rejected'},
      {...note('manual','Give the size of the training corpus.'),source:'manual'}
    );
    assert.equal(outcome.activeSuggestions,3);
    for(const k of ['demonstrationSource','demonstrationCount','trainingValidationSplit','evaluationIsolation','policyDataParity'])
      assert.ok(outcome.omitted.includes(k));
  });

  it('distinguishes reference acquisition from chart aggregation and distinguishes partial overlap from repeated requests',()=>{
    const angle=note('a','Describe how the independent reference was sampled and how many measurements were made.');
    const chart=note('b','Do the Fig. 7(b) markers represent aggregates or a subset? Which observations underlie the reported RMSE?');
    const separate=report(angle,chart);
    assert.equal(separate.topics.referenceProtocol.retained,true);
    assert.equal(separate.topics.plotMarkers.retained,true);
    assert.equal(separate.topics.plotStatistics.retained,true);
    assert.equal(separate.possibleOverlap,true);
    assert.deepEqual(separate.repeatedQuestions,[]);
    const clean=report(note('apparatus','Specify how the independent reference was constructed.'),chart);
    assert.equal(clean.possibleOverlap,false);
    const repeated=report(angle,chart,note('c','Specify the set of observations used for the fixed-camera maximum absolute error.'));
    assert.deepEqual(repeated.repeatedQuestions,['plotStatistics']);
  });
});
