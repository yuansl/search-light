import { Timer } from '../timer.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function manualTimer() {
  const timer = new Timer('test timer', () => {});
  timer.initialize(10);
  timer._autoStart = false;
  timer._timeoutId = 1;
  return timer;
}

function testFailingSubscriberDoesNotBlockOthers() {
  const timer = manualTimer();
  let laterSubscriberRan = false;
  const failing = timer.subscribe({
    onUpdate() {
      throw new Error('expected subscriber failure');
    },
  });
  timer.subscribe({
    onUpdate() {
      laterSubscriberRan = true;
    },
  });

  timer.onUpdate();

  assert(laterSubscriberRan, 'a failing subscriber blocked later work');
  assert(
    !timer._subscribers.includes(failing),
    'a failing subscriber remained registered',
  );
}

function testOneShotUnsubscribesAfterFailure() {
  const timer = manualTimer();
  const oneShot = timer.runOnce(() => {
    throw new Error('expected one-shot failure');
  }, 0);

  timer.onUpdate();

  assert(
    !timer._subscribers.includes(oneShot),
    'a failed one-shot remained registered',
  );
}

testFailingSubscriberDoesNotBlockOthers();
testOneShotUnsubscribesAfterFailure();
print('timer tests passed');
