//! Pure payout and default-protection maths. No storage, no env: every rule
//! here is unit- and property-tested on its own.

use crate::types::BPS;

/// `amount * bps / 10_000`, rounded down. Panics on overflow (checked maths;
/// release builds also keep overflow checks on).
pub fn bps_of(amount: i128, bps: u32) -> i128 {
    amount
        .checked_mul(bps as i128)
        .and_then(|v| v.checked_div(BPS))
        .expect("bps overflow")
}

/// How much of a member's money must stay locked so that, if they walk away,
/// their own funds still pay what they owe.
///
/// `owed` is everything they still have to pay into future rounds. Their
/// collateral already covers part of it, the holdback covers the rest, up to
/// `cap` (the circle's `holdback_bps` share of the pot).
pub fn required_holdback(owed: i128, collateral: i128, cap: i128) -> i128 {
    let uncovered = owed.checked_sub(collateral).expect("overflow").max(0);
    uncovered.min(cap.max(0))
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PayoutSplit {
    /// Sent to the circle reserve.
    pub reserve_cut: i128,
    /// Winner's debt repaid to the reserve.
    pub debt_repaid: i128,
    /// Refills the winner's collateral if a cover used it.
    pub collateral_topup: i128,
    /// Locked until the winner pays their remaining rounds.
    pub holdback: i128,
    /// Transferred to the winner now.
    pub to_winner: i128,
}

impl PayoutSplit {
    pub fn total(&self) -> i128 {
        self.reserve_cut + self.debt_repaid + self.collateral_topup + self.holdback + self.to_winner
    }
}

/// Splits one round's pot.
///
/// * `pot` - tokens collected this round (members x contribution).
/// * `debt` - what the winner owes the reserve.
/// * `collateral` - the winner's current collateral; refilled up to `contribution`.
/// * `owed_after` - what the winner still has to pay in later rounds.
/// * `holdback_cap` - most that may be held back.
///
/// Order: reserve cut, then debt, then collateral refill, then holdback, then
/// the rest goes to the winner. Every step is bounded by what is left, so the
/// parts always add up to `pot` exactly and none is negative.
pub fn split_payout(
    pot: i128,
    reserve_bps: u32,
    debt: i128,
    collateral: i128,
    contribution: i128,
    owed_after: i128,
    holdback_cap: i128,
) -> PayoutSplit {
    assert!(pot >= 0 && debt >= 0 && collateral >= 0, "negative input");
    let mut left = pot;

    let reserve_cut = bps_of(pot, reserve_bps).min(left);
    left -= reserve_cut;

    let debt_repaid = debt.min(left);
    left -= debt_repaid;

    let collateral_topup = (contribution - collateral).max(0).min(left);
    left -= collateral_topup;

    let holdback =
        required_holdback(owed_after, collateral + collateral_topup, holdback_cap).min(left);
    left -= holdback;

    PayoutSplit {
        reserve_cut,
        debt_repaid,
        collateral_topup,
        holdback,
        to_winner: left,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worked_example_full_cover() {
        // 5 members x 10, round 1 winner still owes 4 rounds = 40.
        // Collateral 10 covers 10, holdback 30 covers the rest.
        let s = split_payout(50, 0, 0, 10, 10, 40, 50);
        assert_eq!(s.holdback, 30);
        assert_eq!(s.to_winner, 20);
        assert_eq!(s.total(), 50);
    }

    #[test]
    fn worked_example_forty_percent_cap() {
        // Same circle with holdback capped at 40% of the pot (the master
        // prompt's example): 20 held back, 30 paid now; collateral 10 +
        // holdback 20 cover 30 of the 40 still owed, the reserve covers 10.
        let s = split_payout(50, 0, 0, 10, 10, 40, 20);
        assert_eq!(s.holdback, 20);
        assert_eq!(s.to_winner, 30);
    }

    #[test]
    fn last_winner_has_nothing_held_back() {
        let s = split_payout(50, 200, 0, 10, 10, 0, 50);
        assert_eq!(s.reserve_cut, 1);
        assert_eq!(s.holdback, 0);
        assert_eq!(s.to_winner, 49);
    }

    #[test]
    fn debt_and_collateral_refill_come_first() {
        // Winner was covered twice before their turn: owes 22, collateral used.
        let s = split_payout(50, 0, 22, 0, 10, 20, 50);
        assert_eq!(s.debt_repaid, 22);
        assert_eq!(s.collateral_topup, 10);
        assert_eq!(s.holdback, 10);
        assert_eq!(s.to_winner, 8);
        assert_eq!(s.total(), 50);
    }

    #[test]
    fn huge_debt_is_bounded_by_pot() {
        let s = split_payout(50, 0, 80, 0, 10, 0, 50);
        assert_eq!(s.debt_repaid, 50);
        assert_eq!(s.to_winner, 0);
        assert_eq!(s.total(), 50);
    }
}
