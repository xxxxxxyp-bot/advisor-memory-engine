#!/usr/bin/env node
// Local mentor operations are intentionally not model-callable Cordis tools.
// Read the decision via stdin to avoid putting review text in process arguments.
import path from 'node:path';
import {readFileSync} from 'node:fs';
import workspace from '../engine/src/review_workspace.js';

function run(action,input) {
  const {dataDir,mentorId,projectId,paperId,sourceId,targetId,annotationId}=input;
  if(!path.isAbsolute(dataDir||'') || !mentorId || !projectId)
    throw Error('Expected an absolute dataDir, mentorId and projectId');
  const ws=workspace.ReviewWorkspace.open(dataDir,{mentorId,projectId,publicPack:input.publicPack});
  switch(action) {
    case 'papers': return ws.listSummaries();
    case 'paper-lint': return ws.lintPaper(paperId);
    case 'format-policy': return ws.formatPolicy(paperId);
    case 'propose-format': return ws.proposeFormatPolicy(paperId,input);
    case 'decide-format': return ws.decideFormatPolicy(paperId,targetId,input.action);
    case 'history': return ws.history(paperId);
    case 'recall': return ws.reviewMemory(paperId);
    case 'record': return ws.recordCorrection(paperId,input);
    case 'cases': return ws.listCases();
    case 'propose-release': return ws.proposeRelease(paperId,sourceId,input.relation);
    case 'decide-case': return ws.decideCase(targetId,input.task || input.stage || input.purpose ?
      {relation:input.relation,task:input.task,stage:input.stage,purpose:input.purpose} : input.relation);
    case 'review-plan': return ws.reviewPlan(paperId);
    case 'focus-plan': return ws.focusPlan(paperId,input);
    case 'index-issues': return ws.indexIssues(paperId,input);
    case 'propose-issue': return ws.proposeIssue(paperId,input);
    case 'decide-issue': return ws.decideIssue(paperId,targetId,input.action);
    case 'propose': return ws.proposePreference(paperId,sourceId,input);
    case 'approve': return ws.approvePreference(targetId,input);
    case 'reject': return ws.rejectPreference(targetId,input);
    case 'revoke': return ws.revokePreference(targetId,input);
    case 'resolve': return ws.resolveFollowup(paperId,targetId,input);
    case 'reconfirm': return ws.reconfirmAnnotation(paperId,annotationId,input);
    default: throw Error('Unknown action. See docs/edition14-memory.md');
  }
}
try {
  console.log(JSON.stringify(await run(process.argv[2],JSON.parse(readFileSync(0,'utf8')))));
} catch(err) {
  console.error(err instanceof SyntaxError ? 'Invalid JSON input or journal' : err.message);
  process.exitCode=1;
}
