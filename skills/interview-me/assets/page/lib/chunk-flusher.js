export const PART_WRITE_TIMEOUT_MS = 15_000;

export const ASSEMBLE_TIMEOUT_MS = 180_000;

export const MAX_ATTEMPTS = 3;

export const RETRY_BACKOFF_MS = 120;

export const MAX_PENDING_BYTES = 32 * 1024 * 1024;

export const TARGET_PART_BYTES = 1024 * 1024;

const isTransient = (err) => {
  const name = err && err.name ? String(err.name) : '';
  const msg = err && err.message ? String(err.message) : '';

  return (
    name === 'NotReadableError' ||
    name === 'InvalidStateError' ||
    name === 'AbortError' ||
    /NotReadableError|InvalidStateError|invalidated|snapshot|timed out|timeout/i.test(msg)
  );
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createChunkFlusher({
  slicc,
  withTimeout,
  partsDir,
  name,
  onDiagnostic,
  releaseAfterFlush = false,
  partWriteTimeoutMs = PART_WRITE_TIMEOUT_MS,
  assembleTimeoutMs = ASSEMBLE_TIMEOUT_MS,
  maxAttempts = MAX_ATTEMPTS,
  retryBackoffMs = RETRY_BACKOFF_MS,
  maxPendingBytes = MAX_PENDING_BYTES,
  targetPartBytes = TARGET_PART_BYTES,
}) {
  const diag = (stage, detail) => {
    try {
      if (onDiagnostic) onDiagnostic(stage, detail);
    } catch (_err) {}
  };

  const stats = {
    name,
    chunksQueued: 0,
    chunksFlushed: 0,
    partsWritten: 0,
    bytesWritten: 0,
    retries: 0,
    retriedCalls: 0,
    failedParts: 0,
    droppedForBackpressure: 0,
    peakPendingBytes: 0,
    maxAttemptsSeen: 0,
    assembly: null,
    lastError: null,
  };

  const queue = [];
  let pendingBytes = 0;
  let draining = false;
  let dirReady = null;
  let nextPartIndex = 0;
  let closed = false;

  let poisoned = false;

  async function attempt(label, fn, timeoutMs) {
    let lastErr;
    for (let n = 1; n <= maxAttempts; n++) {
      try {
        const result = await withTimeout(Promise.resolve().then(fn), timeoutMs, `${name}:${label}`);
        if (n > 1) {
          stats.retriedCalls++;
          stats.maxAttemptsSeen = Math.max(stats.maxAttemptsSeen, n);
          diag('chunk-flush:retry-succeeded', {
            name,
            label,
            attempts: n,
            error: lastErr && lastErr.message,
          });
        }
        return result;
      } catch (err) {
        lastErr = err;
        const transient = isTransient(err);
        if (n < maxAttempts && transient) {
          stats.retries++;
          stats.maxAttemptsSeen = Math.max(stats.maxAttemptsSeen, n);
          diag('chunk-flush:retry', {
            name,
            label,
            attempt: n,
            of: maxAttempts,
            errorName: err && err.name,
            message: err && err.message,
          });
          await sleep(retryBackoffMs * n);
          continue;
        }

        diag('chunk-flush:call-failed', {
          name,
          label,
          attempts: n,
          transient,
          errorName: err && err.name,
          message: err && err.message,
        });
        throw err;
      }
    }
    throw lastErr;
  }

  async function ensureDir() {
    if (!dirReady) {
      dirReady = attempt('mkdir', () => slicc.mkdir(partsDir), partWriteTimeoutMs).catch((err) => {
        dirReady = null;
        throw err;
      });
    }
    return dirReady;
  }

  const partName = (i) => `${partsDir}/${String(i).padStart(6, '0')}.part`;

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const batch = [];
        let batchBytes = 0;
        while (
          queue.length &&
          (batch.length === 0 || batchBytes + queue[0].size <= targetPartBytes)
        ) {
          const item = queue.shift();
          pendingBytes -= item.size;
          batch.push(item);
          batchBytes += item.size;
          if (batchBytes >= targetPartBytes) break;
        }
        const partIndex = nextPartIndex++;
        try {
          await ensureDir();

          const bytes = new Uint8Array(await new Blob(batch.map((b) => b.blob)).arrayBuffer());
          await attempt(
            `write-part-${partIndex}`,
            () => slicc.writeFileBinary(partName(partIndex), bytes),
            partWriteTimeoutMs
          );
          stats.partsWritten++;
          stats.bytesWritten += bytes.length;
          stats.chunksFlushed += batch.length;
          if (releaseAfterFlush) for (const b of batch) if (b.release) b.release();
        } catch (err) {
          stats.failedParts++;
          stats.lastError = err && err.message;
          poisoned = true;
          diag('chunk-flush:part-lost', {
            name,
            partIndex,
            chunks: batch.length,
            message: err && err.message,
          });
        }
      }
    } finally {
      draining = false;
    }
  }

  return {
    append(blob, release) {
      if (closed || !blob || !blob.size) return;
      if (pendingBytes + blob.size > maxPendingBytes) {
        stats.droppedForBackpressure++;
        poisoned = true;
        diag('chunk-flush:backpressure', { name, pendingBytes, size: blob.size, maxPendingBytes });
        return;
      }
      queue.push({ blob, size: blob.size, release });
      pendingBytes += blob.size;
      stats.chunksQueued++;
      stats.peakPendingBytes = Math.max(stats.peakPendingBytes, pendingBytes);
      drain();
    },

    async settle() {
      await drain();

      let guard = 0;
      while ((queue.length || draining) && guard++ < 600) await sleep(50);
      return { ...stats, pendingBytes, queueLength: queue.length };
    },

    isUsable() {
      return (
        !poisoned &&
        stats.partsWritten > 0 &&
        stats.failedParts === 0 &&
        stats.droppedForBackpressure === 0
      );
    },

    getStats() {
      return {
        ...stats,
        pendingBytes,
        queueLength: queue.length,
        usable: !poisoned && stats.failedParts === 0,
      };
    },

    async assemble(destPath) {
      closed = true;
      await this.settle();
      if (!this.isUsable()) {
        const why = poisoned ? 'part sequence incomplete' : 'no parts written';
        stats.assembly = { ok: false, method: 'none', reason: why };
        diag('chunk-flush:assemble-skipped', { name, reason: why, stats: this.getStats() });
        return stats.assembly;
      }

      const expectedBytes = stats.bytesWritten;
      let method = null;
      let err0 = null;

      try {
        await attempt('assemble', () => slicc.assemble(partsDir, destPath), assembleTimeoutMs);
        method = 'server';
      } catch (err) {
        err0 = err;
      }

      if (!method) {
        diag('chunk-flush:assemble-fallback', { name, reason: err0 && err0.message });
        try {
          const entries = await attempt(
            'readDir-parts',
            () => slicc.readDir(partsDir),
            assembleTimeoutMs
          );
          const names = (entries || [])
            .map((e) => (typeof e === 'string' ? e : e && e.name))
            .filter((n) => n && n.endsWith('.part'))
            .sort();
          const buf = new Uint8Array(expectedBytes);
          let off = 0;
          for (const n of names) {
            const part = await attempt(
              `read-part-${n}`,
              () => slicc.readFileBinary(`${partsDir}/${n}`),
              partWriteTimeoutMs
            );
            const u8 = part instanceof Uint8Array ? part : new Uint8Array(part);
            buf.set(u8, off);
            off += u8.length;
          }
          await attempt(
            'write-assembled',
            () => slicc.writeFileBinary(destPath, buf.subarray(0, off)),
            assembleTimeoutMs
          );
          method = 'page-fallback';
        } catch (err) {
          stats.assembly = {
            ok: false,
            method: 'failed',
            reason: err && err.message,
            expectedBytes,
          };
          diag('chunk-flush:assemble-failed', { name, message: err && err.message });
          return stats.assembly;
        }
      }

      let actualBytes = null;
      try {
        const st = await attempt('stat-assembled', () => slicc.stat(destPath), partWriteTimeoutMs);
        actualBytes = st && (st.size != null ? st.size : st.length);
      } catch (_err) {
        actualBytes = null;
      }
      const ok = actualBytes === expectedBytes;
      stats.assembly = {
        ok,
        method,
        expectedBytes,
        actualBytes,
        parts: stats.partsWritten,
        degraded: method === 'page-fallback',
      };
      diag(ok ? 'chunk-flush:assembled' : 'chunk-flush:assemble-size-mismatch', {
        name,
        ...stats.assembly,
      });
      return stats.assembly;
    },

    async cleanup() {
      try {
        await attempt('cleanup', () => slicc.removeParts(partsDir), assembleTimeoutMs);
        return true;
      } catch (err) {
        diag('chunk-flush:cleanup-failed', { name, message: err && err.message });
        return false;
      }
    },
  };
}

export function writeTimeoutForBytes(bytes) {
  return Math.max(15_000, Math.ceil(bytes / (2 * 1024 * 1024)) * 1000);
}
