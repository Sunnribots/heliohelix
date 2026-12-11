import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createOccupancy} from './occupancy.mjs';

test('official OcTree retains shared branches as mirror surfaces stream out', async () => {
  const tree = await createOccupancy(await readFile(new URL('./vendor/octomap.wasm', import.meta.url)));
  tree.reset(0.5);
  tree.set(-1,2,3,true);
  tree.set(-1.5,2,3,true);
  assert.equal(tree.has(-1,2,3),true);
  tree.set(-1,2,3,false);
  assert.equal(tree.has(-1,2,3),false);
  assert.equal(tree.has(-1.5,2,3),true);
  tree.set(-1.5,2,3,false);
  assert.equal(tree.has(-1.5,2,3),false);
  tree.dispose();
  assert.equal(tree.size,0);
});
