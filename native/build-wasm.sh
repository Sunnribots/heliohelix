#!/usr/bin/env bash
set -euo pipefail
# Run with WASI SDK 25 and OctoMap 1.10.0 source directories.
sdk=${1:?WASI SDK directory}
upstream=${2:?OctoMap source directory}
root=$(cd "$(dirname "$0")/.." && pwd)
src="$upstream/octomap/src"
"$sdk/bin/clang++" -std=c++17 -O2 -DNDEBUG -fno-exceptions -Wno-return-type -mexec-model=reactor \
  -I"$upstream/octomap/include" "$root/native/occupancy.cpp" \
  "$src/OcTree.cpp" "$src/OcTreeNode.cpp" "$src/AbstractOcTree.cpp" "$src/AbstractOccupancyOcTree.cpp" \
  "$src/Pointcloud.cpp" "$src/ScanGraph.cpp" "$src/math/Vector3.cpp" \
  "$src/math/Quaternion.cpp" "$src/math/Pose6D.cpp" \
  -Wl,--gc-sections -Wl,--strip-all -Wl,--export=occupancy_reset \
  -Wl,--export=occupancy_set -Wl,--export=occupancy_has -Wl,--export=occupancy_size \
  -o "$root/vendor/octomap.wasm"
cp "$upstream/octomap/LICENSE.txt" "$root/vendor/OCTOMAP-LICENSE.txt"
