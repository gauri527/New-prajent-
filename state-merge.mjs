const MISSING = Symbol('missing');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  if (value === MISSING) return MISSING;
  return JSON.parse(JSON.stringify(value));
}

function equal(left, right) {
  if (left === right) return true;
  if (left === MISSING || right === MISSING || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) &&
      left.length === right.length && left.every((value, index) => equal(value, right[index]));
  }
  if (isPlainObject(left) || isPlainObject(right)) {
    if (!isPlainObject(left) || !isPlainObject(right)) return false;
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return equal(leftKeys, rightKeys) &&
      leftKeys.every((key) => equal(left[key], right[key]));
  }
  return false;
}

function choice(value) {
  return value === MISSING ? { exists: false } : { exists: true, value: clone(value) };
}

function mergeValue(base, local, remote, path, conflicts) {
  if (equal(local, base)) return clone(remote);
  if (equal(remote, base) || equal(local, remote)) return clone(local);

  if (isPlainObject(base) && isPlainObject(local) && isPlainObject(remote)) {
    const merged = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    for (const key of keys) {
      const value = mergeValue(
        Object.hasOwn(base, key) ? base[key] : MISSING,
        Object.hasOwn(local, key) ? local[key] : MISSING,
        Object.hasOwn(remote, key) ? remote[key] : MISSING,
        [...path, key],
        conflicts
      );
      if (value !== MISSING) merged[key] = value;
    }
    return merged;
  }

  if (path.length === 1 && path[0] === 'workers' &&
      Array.isArray(base) && Array.isArray(local) && Array.isArray(remote)) {
    const toMap = (workers) => new Map(workers.map((worker) => [worker.id, worker]));
    const baseWorkers = toMap(base);
    const localWorkers = toMap(local);
    const remoteWorkers = toMap(remote);
    const ids = new Set([...localWorkers.keys(), ...remoteWorkers.keys(), ...baseWorkers.keys()]);
    const merged = [];
    for (const id of ids) {
      const worker = mergeValue(
        baseWorkers.has(id) ? baseWorkers.get(id) : MISSING,
        localWorkers.has(id) ? localWorkers.get(id) : MISSING,
        remoteWorkers.has(id) ? remoteWorkers.get(id) : MISSING,
        [...path, id],
        conflicts
      );
      if (worker !== MISSING) merged.push(worker);
    }
    return merged;
  }

  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(remote) &&
      base.length === local.length && base.length === remote.length) {
    return base.map((value, index) => mergeValue(
      value,
      local[index],
      remote[index],
      [...path, String(index)],
      conflicts
    ));
  }

  conflicts.push({ path, local: choice(local), remote: choice(remote) });
  return clone(local);
}

export function mergeAttendanceState(base, local, remote) {
  const conflicts = [];
  const state = mergeValue(base, local, remote, [], conflicts);
  return { state, conflicts };
}

export function equalAttendanceState(left, right) {
  return equal(left, right);
}

function assignChoice(target, key, selected) {
  if (!selected.exists) {
    if (Array.isArray(target)) target.splice(Number(key), 1);
    else delete target[key];
    return;
  }
  target[key] = clone(selected.value);
}

export function applyConflictChoice(state, conflict, selected) {
  const [root, ...rest] = conflict.path;
  if (root === 'workers' && rest.length > 0) {
    const [workerId, ...workerPath] = rest;
    const workers = state.workers;
    const index = workers.findIndex((worker) => worker.id === workerId);
    if (workerPath.length === 0) {
      if (!selected.exists) {
        if (index >= 0) workers.splice(index, 1);
      } else if (index >= 0) {
        workers[index] = clone(selected.value);
      } else {
        workers.push(clone(selected.value));
      }
      return state;
    }
    if (index < 0) {
      if (!selected.exists) return state;
      workers.push({ id: workerId });
    }
    const worker = workers.find((item) => item.id === workerId);
    let target = worker;
    for (const key of workerPath.slice(0, -1)) {
      if (!isPlainObject(target[key]) && !Array.isArray(target[key])) target[key] = {};
      target = target[key];
    }
    assignChoice(target, workerPath[workerPath.length - 1], selected);
    return state;
  }

  let target = state;
  for (const key of conflict.path.slice(0, -1)) {
    target = target[key];
  }
  assignChoice(target, conflict.path[conflict.path.length - 1], selected);
  return state;
}
