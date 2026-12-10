import test from 'node:test';
import assert from 'node:assert/strict';
import { cockpitKeyVerdict } from './pay-keys.js';

// P2-debt (pay-digit): remappable cockpit keys must never hijack typing.
test('pay-keys: Escape always closes, even from inside a field', () => {
  assert.equal(cockpitKeyVerdict({ key: 'Escape', tag: 'INPUT', tenderFocused: true, laneMatched: false, withModifier: false }), 'close');
  assert.equal(cockpitKeyVerdict({ key: 'Escape', tag: 'SELECT', tenderFocused: false, laneMatched: false, withModifier: false }), 'close');
});

test('pay-keys: Enter validates from the tender field and the void, never from a select', () => {
  assert.equal(cockpitKeyVerdict({ key: 'Enter', tag: 'INPUT', tenderFocused: true, laneMatched: false, withModifier: false }), 'validate');
  assert.equal(cockpitKeyVerdict({ key: 'Enter', tag: 'DIV', tenderFocused: false, laneMatched: false, withModifier: false }), 'validate');
  assert.equal(cockpitKeyVerdict({ key: 'Enter', tag: 'SELECT', tenderFocused: false, laneMatched: false, withModifier: false }), 'field');
  assert.equal(cockpitKeyVerdict({ key: 'Enter', tag: 'INPUT', tenderFocused: false, laneMatched: false, withModifier: false }), 'field');
});

test('pay-keys: printable typing in a field wins over remapped lane keys (the 5000 case)', () => {
  // pay.1000 remapped to '5': typing 5000 must type, not slam the preset.
  assert.equal(cockpitKeyVerdict({ key: '5', tag: 'INPUT', tenderFocused: true, laneMatched: true, withModifier: false }), 'field');
  assert.equal(cockpitKeyVerdict({ key: '2', tag: 'SELECT', tenderFocused: false, laneMatched: false, withModifier: false }), 'field');
});

test('pay-keys: non-printable lane keys (F1..F12) still work from fields', () => {
  assert.equal(cockpitKeyVerdict({ key: 'F1', tag: 'INPUT', tenderFocused: true, laneMatched: true, withModifier: false }), 'lane');
  assert.equal(cockpitKeyVerdict({ key: 'F1', tag: 'DIV', tenderFocused: false, laneMatched: true, withModifier: false }), 'lane');
});

test('pay-keys: modifiers and idle keys are ignored, never swallowed', () => {
  assert.equal(cockpitKeyVerdict({ key: 's', tag: 'DIV', tenderFocused: false, laneMatched: false, withModifier: true }), 'ignore');
  assert.equal(cockpitKeyVerdict({ key: 'a', tag: 'DIV', tenderFocused: false, laneMatched: false, withModifier: false }), 'ignore');
});
