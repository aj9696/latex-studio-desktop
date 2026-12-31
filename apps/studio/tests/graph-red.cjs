// Each run uses a disposable profile and the read-only offline Codex fixture.
// Change STUDIO_TEST_SHOTS between runs to keep separate evidence directories.
require('./graph-harness.cjs')('offline-red')
