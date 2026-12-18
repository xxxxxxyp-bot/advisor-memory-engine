'use strict';
// Optional asynchronous BM25 worker. One engine owns one archive and one child.
// No shell, credentials, document identifiers or manuscript text in argv.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { accessSync, constants } = require('node:fs');
const path = require('node:path');

const PROGRAM = path.join(__dirname, '../../native/retrieval/target/release',
  process.platform === 'win32' ? 'advisor-rank.exe' : 'advisor-rank');

function sameTexts(left, right) {
  return left?.length === right.length && right.every((text, i) => left[i] === text);
}

class NativeRanker {
  constructor({ program = PROGRAM, timeoutMs = 10000, idleMs = 30000 } = {}) {
    this.program = program;
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.sequence = 0;
    this.queue = Promise.resolve();
    this.closed = false;
    this.retryAt = 0;
  }

  score(texts, query, stopwords) {
    // Only one in-flight request. Never let overlapping agents reuse the
    // other agent's corpus when semantic filtering selects a different subset.
    const task = this.queue.then(() => this._request(texts, query, stopwords));
    this.queue = task.catch(() => {});
    return task;
  }

  _request(texts, query, stopwords) {
    if (this.closed || Date.now() < this.retryAt) throw Error('ranker_unavailable');
    const changed = !sameTexts(this.indexed, texts);
    const id = ++this.sequence;
    const line = JSON.stringify({
      v: 1, id, query: String(query).toLowerCase(),
      ...(changed ? { texts: texts.map(t => t.toLowerCase()), stopwords: [...stopwords] } : {})
    }) + '\n';
    clearTimeout(this.idle);
    if (!this.child) this._start();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this._stop(true), this.timeoutMs);
      this.pending = { id, texts, resolve, reject, timer };
      try {
        this.child.stdin.write(line, err => {
          if (err && this.pending?.id === id) this._stop(true);
        });
      } catch { this._stop(true); }
    });
  }

  _start() {
    const child = spawn(this.program, [], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: {}
    });
    this.child = child;
    // Pending timers keep the caller alive. An idle worker must never keep Node alive.
    child.unref();
    child.stdin.unref?.();
    child.stdout.unref?.();
    const fail = () => { if (this.child === child) this._stop(true); };
    child.on('error', fail);
    child.on('exit', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    const replies = createInterface({ input: child.stdout });
    replies.on('error', fail);
    replies.on('close', fail);
    replies.on('line', line => {
      if (this.child !== child) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return fail(); }
      const req = this.pending;
      if (!req || reply?.v !== 1 || reply.id !== req.id ||
          !Array.isArray(reply.scores) || reply.scores.length !== req.texts.length ||
          !reply.scores.every(s => Number.isFinite(s) && s >= 0)) return fail();
      clearTimeout(req.timer);
      this.pending = null;
      this.indexed = req.texts;
      this.idle = setTimeout(() => this._stop(false), this.idleMs).unref();
      req.resolve(reply.scores);
    });
  }

  _stop(failed) {
    const child = this.child;
    this.child = this.indexed = null;
    clearTimeout(this.idle);
    if (failed) this.retryAt = Date.now() + 30000;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(Error('ranker_unavailable'));
      this.pending = null;
    }
    if (child) {
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill('SIGKILL');
    }
  }

  close() {
    this.closed = true;
    this._stop(false);
  }
}

function createNativeRanker(enabled = process.env.ADVISOR_RUST_RANK === '1') {
  if (enabled !== true) return null;
  try { accessSync(PROGRAM, constants.X_OK); } catch { return null; }
  return new NativeRanker();
}

module.exports = { NativeRanker, createNativeRanker, sameTexts, PROGRAM };
