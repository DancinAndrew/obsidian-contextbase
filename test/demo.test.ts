import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('demo starts without saved decisions or their distinctive answers', () => {
  const root = mkdtempSync(join(tmpdir(), 'contextbase-demo-test-'));
  const vault = join(root, 'vault');
  try {
    execFileSync('bash', ['scripts/demo-setup.sh', vault]);
    const readNotes = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? readNotes(path) : readFileSync(path, 'utf8');
    }).join('\n');
    const notes = readNotes(vault);
    assert.doesNotMatch(notes, /半天|嵐山太趕|祇園的京料理|晚上七點|已經訂好|已訂好/);
    assert.ok(!readdirSync(vault).includes('Agent Memory'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
