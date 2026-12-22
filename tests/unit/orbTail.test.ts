import assert from 'node:assert/strict';
import { tailBlocksToRemove } from '../../src/services/voiceRecorder';

for (const rate of [16000, 44100, 48000]) {
  for (const received of [0, 1, 3, 6, 14, 60]) {
    const removed = tailBlocksToRemove(received, rate, 4096);
    assert.ok(removed >= 0 && removed <= received);
    const kept = received - removed;
    assert.equal(kept, Math.min(received, Math.ceil(0.36 * rate / 4096) + 1));
  }
}
