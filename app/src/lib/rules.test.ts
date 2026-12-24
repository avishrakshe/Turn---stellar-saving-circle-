// The app predicts what the contracts will accept and what the relay will sign.
// These tests pin those predictions to the contracts' own worked examples and to
// api/relay.ts, so a change on one side can't silently drift from the other.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { autopayRuleNames as relayRuleNames } from '../../../api/relay.ts'
import { autopayLimits, autopayRuleNames } from './autopay.ts'
import { explain } from './chain.ts'
import { FACTORY, TOKEN, UNIT } from './config.ts'
import { duration, money, parseAmount, period } from './format.ts'
import { dueSteps, MAX_ROUND_SECS, potSplit, refuseTerms, Status } from './turn.ts'
import type { Circle, Member } from './turn.ts'

const CIRCLE = 'CA5XSAMIGZ3C3SYS64TTYBL76NLNEZDSYCQ7CJMWZTLEZAB7J6SXBUZH'

describe('money and amounts', () => {
  test('formats whole and fractional amounts', () => {
    assert.equal(money(10n * UNIT, 'TUSD'), '10 TUSD')
    assert.equal(money(12_500_000n, 'TUSD'), '1.25 TUSD')
    assert.equal(money(-5n * UNIT, 'TUSD'), '-5 TUSD')
    assert.equal(money(1_234n * UNIT, 'TUSD'), '1,234 TUSD')
  })

  test('parses positive amounts with up to 7 decimals', () => {
    assert.equal(parseAmount('12.5'), 125_000_000n)
    assert.equal(parseAmount(' 10 '), 10n * UNIT)
    assert.equal(parseAmount('0.0000001'), 1n)
  })

  test('refuses zero, negatives, too many decimals and junk', () => {
    for (const bad of ['0', '0.0', '-1', '1.12345678', '1e3', 'abc', '', '1,000']) assert.equal(parseAmount(bad), null, bad)
  })
})

describe('durations', () => {
  test('reads naturally', () => {
    assert.equal(duration(45), '45 s')
    assert.equal(duration(125), '2 min 05 s')
    assert.equal(duration(3_600), '1 hour')
    assert.equal(duration(5_000), '1 hour')
    assert.equal(duration(7_200), '2 hours')
    assert.equal(duration(259_200), '3 days')
    assert.equal(duration(-5), '0 s')
  })

  test('periods drop empty seconds and name the usual ones', () => {
    assert.equal(period(60), '1 min')
    assert.equal(period(120), '2 min')
    assert.equal(period(86_400), 'day')
    assert.equal(period(604_800), 'week')
    assert.equal(period(2_592_000), 'month')
  })
})

describe('pot split matches the contract (contracts/turn_circle/src/math.rs)', () => {
  const fullCover = { contribution: 10n, holdback_bps: 10_000, reserve_bps: 0 }

  test('worked example: 5 members x 10, first winner gets 20 and 30 stays locked', () => {
    assert.deepEqual(potSplit(fullCover, 5, 0), { pot: 50n, reserveCut: 0n, heldBack: 30n, now: 20n })
  })

  test('the last winner has nothing held back; the reserve takes its cut', () => {
    assert.deepEqual(potSplit({ ...fullCover, reserve_bps: 200 }, 5, 4), { pot: 50n, reserveCut: 1n, heldBack: 0n, now: 49n })
  })

  test('the holdback cap limits what is held back', () => {
    assert.equal(potSplit({ ...fullCover, holdback_bps: 4_000 }, 5, 0).heldBack, 20n)
  })

  test('the parts always add up to the pot', () => {
    for (let members = 2; members <= 12; members++) {
      for (let round = 0; round < members; round++) {
        const s = potSplit({ contribution: 7n * UNIT, holdback_bps: 10_000, reserve_bps: 200 }, members, round)
        assert.equal(s.reserveCut + s.heldBack + s.now, s.pot)
        assert.ok(s.now >= 0n && s.heldBack >= 0n)
      }
    }
  })
})

describe('auto-pay limits', () => {
  test('a demo circle: one share plus the late fee, every half round', () => {
    // 4 members, 10 TUSD every 2 minutes: the app sets a 10% late fee.
    const limits = autopayLimits({ contribution: 10n * UNIT, late_fee_bps: 1_000, round_secs: 120n })
    assert.equal(limits.limit, 11n * UNIT)
    assert.equal(limits.periodLedgers, 12)
  })

  test('the period never drops below one ledger', () => {
    assert.equal(autopayLimits({ contribution: UNIT, late_fee_bps: 0, round_secs: 1n }).periodLedgers, 1)
  })

  test('rule names match what the relay looks for', () => {
    assert.deepEqual(autopayRuleNames(CIRCLE), relayRuleNames(CIRCLE))
    assert.deepEqual(autopayRuleNames(CIRCLE), { circle: 'autopay:CA5XSAMIGZ3C', token: 'autocap:CA5XSAMIGZ3C' })
  })
})

describe('circles this app refuses to join', () => {
  test('its own circles are fine, up to monthly rounds', () => {
    assert.equal(refuseTerms({ token: TOKEN, round_secs: 120n }), null)
    assert.equal(refuseTerms({ token: TOKEN, round_secs: 2_592_000n }), null)
  })

  test('an unknown token, or rounds long enough to trap a deposit', () => {
    assert.match(refuseTerms({ token: CIRCLE, round_secs: 120n }) ?? '', /token/)
    assert.match(refuseTerms({ token: TOKEN, round_secs: BigInt(MAX_ROUND_SECS) + 1n }) ?? '', /three months/)
  })
})

describe('contract errors', () => {
  test('code 2 means different things in a circle and in the factory', () => {
    assert.match(explain(new Error('HostError: Error(Contract, #2)')), /already started/)
    assert.match(explain(new Error(`HostError: Error(Contract, #2) ${FACTORY}`)), /50 circles/)
  })

  test('a paused factory is named', () => {
    assert.match(explain(new Error('HostError: Error(Contract, #1000)')), /paused/)
  })
})

describe('due steps: what anyone may trigger', () => {
  const member = (address: string, info: Partial<Member['info']> = {}, settled = false): Member => ({
    address,
    settled_this_round: settled,
    owed_this_round: 10n,
    info: { position: 0, score_at_join: 500, collateral: 10n, held_back: 0n, debt: 0n, received: false, defaulted: false, claimed: false, ...info },
  })
  const circle = (status: number, members: Member[], current_round = 0): Circle => ({
    id: CIRCLE,
    config: {
      token: 'T',
      contribution: 10n,
      max_members: members.length,
      round_secs: 120n,
      grace_secs: 20n,
      holdback_bps: 10_000,
      reserve_bps: 200,
      late_fee_bps: 1_000,
      payout_mode: { tag: 'Fixed', values: undefined },
      local_name: 'Test',
      demo: true,
    },
    state: { status, current_round, round_start: 1_000n, member_count: members.length, settled_count: 0, pot: 0n, reserve: 0n },
    members,
  })
  // Deadline is 1_120; the app waits 6 s more for the ledger clock.
  const AFTER_DEADLINE = 1_130
  const AFTER_GRACE = 1_150

  test('nothing while forming or before the deadline', () => {
    assert.deepEqual(dueSteps(circle(Status.Forming, [member('A')]), AFTER_GRACE), [])
    assert.deepEqual(dueSteps(circle(Status.Active, [member('A', {}, true), member('B')]), 1_110), [])
  })

  test('when everyone paid, the payout goes to this round’s seat', () => {
    const c = circle(Status.Active, [member('A', {}, true), member('B', {}, true)], 1)
    assert.deepEqual(dueSteps(c, AFTER_DEADLINE), [{ kind: 'payout', member: 'B' }])
  })

  test('a member who has not had the pot yet is covered at once', () => {
    const c = circle(Status.Active, [member('A', {}, true), member('B')])
    assert.deepEqual(dueSteps(c, AFTER_DEADLINE), [
      { kind: 'cover', member: 'B' },
      { kind: 'payout', member: 'A' },
    ])
  })

  test('a past winner gets the grace period, then is slashed', () => {
    const c = circle(Status.Active, [member('A', { received: true }), member('B', {}, true)], 1)
    assert.deepEqual(dueSteps(c, AFTER_DEADLINE), [])
    assert.deepEqual(dueSteps(c, AFTER_GRACE), [
      { kind: 'slash', member: 'A' },
      { kind: 'payout', member: 'B' },
    ])
  })

  test('when the circle ends, everyone who did not walk away can claim', () => {
    const c = circle(Status.Completed, [member('A', { received: true, defaulted: true }), member('B', { claimed: true }), member('C')])
    assert.deepEqual(dueSteps(c, AFTER_GRACE), [{ kind: 'claim', member: 'C' }])
  })
})
