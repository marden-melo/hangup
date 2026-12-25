import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delay } from '../src/delay.ts'

const base = { usual: 10_000, failed: false, waits: [] }
const wait = (from: number, to: number, cancelled = false) => ({ from, to, cancelled })

test('subtracts what the command usually does after the call', () => {
  assert.equal(delay({ ...base, took: 15_000 }), 5000)
  assert.equal(delay({ ...base, took: 9000 }), 0)
})

test('subtracts nothing when the command failed', () => {
  assert.equal(delay({ ...base, took: 9000, failed: true }), 9000)
})

test('counts the time in which the client was seen waiting', () => {
  assert.equal(delay({ ...base, took: 9000, waits: [wait(0, 8000)] }), 8000)
  assert.equal(delay({ ...base, took: 12_000, waits: [wait(0, 12_000, true)] }), 12_000)
  // Two calls at the same time, then another one.
  const waits = [wait(5000, 6000), wait(500, 2000), wait(0, 1000)]
  assert.equal(delay({ ...base, took: 9000, waits }), 3000)
})

test('does not blame a call that was left open when the usual work was done', () => {
  // It let go of the call at once, without closing the connection, and worked a little faster.
  assert.equal(delay({ ...base, took: 9500, waits: [wait(0, 9500)] }), 0)
  assert.equal(delay({ ...base, took: 9500, waits: [wait(0, 1000), wait(1000, 9500)] }), 1000)
})

test('does not trust a connection that closed as the command ended', () => {
  // It gave up after 5 s, left the connection open and did its usual work.
  assert.equal(delay({ ...base, took: 15_000, waits: [wait(0, 14_990)] }), 5000)
  // It ended too soon to have done its usual work.
  assert.equal(delay({ ...base, took: 8000, waits: [wait(0, 7990)] }), 7990)
  // It gave up twice, with some work in between.
  assert.equal(delay({ ...base, took: 8000, waits: [wait(0, 1000), wait(6990, 7990)] }), 2000)
})
