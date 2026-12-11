#include <octomap/OcTree.h>
#include <cmath>

namespace {
octomap::OcTree* tree = nullptr;
}

extern "C" {
void occupancy_reset(double resolution) {
    delete tree;
    tree = resolution > 0 ? new octomap::OcTree(resolution) : nullptr;
}

int occupancy_set(double x, double y, double z, int occupied) {
    octomap::OcTreeKey key;
    if (!tree || !tree->coordToKeyChecked(x, y, z, key)) return 0;
    if (occupied) {
        tree->setNodeValue(key, tree->getClampingThresMaxLog(), true);
    } else if (tree->search(key)) {
        tree->deleteNode(key);
        // OctoMap leaves an empty root after the last branch is deleted.
        if (tree->size() == 1) tree->clear();
    }
    return 1;
}

int occupancy_has(double x, double y, double z) {
    if (!tree) return 0;
    const auto* node = tree->search(x, y, z);
    return node && tree->isNodeOccupied(node);
}

unsigned occupancy_size() {
    return tree ? static_cast<unsigned>(tree->size()) : 0;
}
}
