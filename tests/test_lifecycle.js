import {
  PropertyPatchSet,
  SignalConnectionSet,
  restoreActorBestEffort,
} from '../lifecycle.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function testRestoresOwnedProperty() {
  const original = () => 'original';
  const replacement = () => 'replacement';
  const target = { method: original };
  const patches = new PropertyPatchSet();

  patches.patch(target, 'method', replacement);
  patches.restore();

  assert(target.method === original, 'owned property was not restored');
}

function testRemovesInjectedProperty() {
  const target = {};
  const patches = new PropertyPatchSet();

  patches.patch(target, 'searchLight', patches);
  patches.restore();

  assert(
    !Object.prototype.hasOwnProperty.call(target, 'searchLight'),
    'injected property was not removed',
  );
}

function testRestoresInheritedProperty() {
  const original = () => 'original';
  const prototype = { method: original };
  const target = Object.create(prototype);
  const patches = new PropertyPatchSet();

  patches.patch(target, 'method', () => 'replacement');
  patches.restore();

  assert(target.method === original, 'inherited property was not restored');
  assert(
    !Object.prototype.hasOwnProperty.call(target, 'method'),
    'restore left an own property over the prototype',
  );
}

function testPreservesNewOwner() {
  const target = { method: () => 'original' };
  const patches = new PropertyPatchSet();
  const replacement = () => 'replacement';
  const newerReplacement = () => 'newer replacement';

  patches.patch(target, 'method', replacement);
  target.method = newerReplacement;
  patches.restore();

  assert(
    target.method === newerReplacement,
    'restore overwrote a newer owner',
  );
}

function testRestoreIsIdempotent() {
  const original = { value: true };
  const target = { state: original };
  const patches = new PropertyPatchSet();

  patches.patch(target, 'state', { value: false });
  patches.restore();
  patches.restore();

  assert(target.state === original, 'repeated restore changed state');
}

function testSignalConnectionsRollbackPartialSetup() {
  const disconnected = [];
  const first = {
    connect() {
      return 17;
    },
    disconnect(id) {
      disconnected.push(id);
    },
  };
  const second = {
    connect() {
      throw new Error('connect failed');
    },
  };
  const signals = new SignalConnectionSet();

  let failed = false;
  try {
    signals.connectAll([
      [first, 'first', () => {}],
      [second, 'second', () => {}],
    ]);
  } catch (err) {
    failed = err.message === 'connect failed';
  }

  assert(failed, 'connect failure was swallowed');
  assert(
    disconnected.length === 1 && disconnected[0] === 17,
    'partial signal setup was not rolled back',
  );
}

function testActorRestoreContainsDisposedWrapperFailure() {
  const actor = {
    get_parent() {
      throw new Error('disposed actor');
    },
  };

  const errors = restoreActorBestEffort(actor, {}, {});

  assert(errors.length === 1, 'disposed actor failure escaped cleanup');
  assert(errors[0].message === 'disposed actor', 'wrong restore error recorded');
}

testRestoresOwnedProperty();
testRemovesInjectedProperty();
testRestoresInheritedProperty();
testPreservesNewOwner();
testRestoreIsIdempotent();
testSignalConnectionsRollbackPartialSetup();
testActorRestoreContainsDisposedWrapperFailure();
print('lifecycle tests passed');
