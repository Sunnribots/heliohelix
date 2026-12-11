// OctoMap's reactor uses WASI only for C++ runtime initialization and diagnostic streams.
export async function createOccupancy(bytes) {
  let api;
  const u32 = (address, value) => new DataView(api.memory.buffer).setUint32(address, value, true);
  const wasi = {
    args_sizes_get: (count, length) => {u32(count, 0); u32(length, 0); return 0;},
    args_get: () => 0,
    environ_sizes_get: (count, length) => {u32(count, 0); u32(length, 0); return 0;},
    environ_get: () => 0,
    fd_write: (_fd, iov, length, written) => {
      const mem = new DataView(api.memory.buffer);
      let size = 0;
      for (let i = 0; i < length; i++) size += mem.getUint32(iov + i * 8 + 4, true);
      u32(written, size);
      return 0;
    },
    fd_prestat_get: () => 8, fd_prestat_dir_name: () => 8, fd_read: () => 8,
    fd_close: () => 8, fd_seek: () => 8, fd_fdstat_get: () => 8,
    proc_exit: code => {throw new Error('OctoMap WASM exit ' + code);}
  };
  const {instance} = await WebAssembly.instantiate(bytes, {wasi_snapshot_preview1: wasi});
  api = instance.exports;
  api._initialize();
  return {
    reset: resolution => api.occupancy_reset(resolution),
    set(x,y,z,occupied) {
      if (!api.occupancy_set(x,y,z,Number(occupied))) throw new RangeError('镜面位置超出 OctoMap 坐标范围');
    },
    has: (x,y,z) => Boolean(api.occupancy_has(x,y,z)),
    get size() {return api.occupancy_size();},
    dispose: () => api.occupancy_reset(0)
  };
}
