use soroban_sdk::{contracterror, contracttype, Address, String};

/// Basis points denominator (100% = 10_000).
pub const BPS: i128 = 10_000;
/// Hard cap on members, so every per-member loop stays small and the
/// `paid`/`covered` round bitmaps fit in a u64.
pub const MAX_MEMBERS: u32 = 20;
/// Shortest round allowed outside demo mode: one day.
pub const MIN_ROUND_SECS: u64 = 86_400;
/// Shortest round allowed in demo mode: one minute.
pub const MIN_DEMO_ROUND_SECS: u64 = 60;
pub const MAX_LOCAL_NAME_LEN: u32 = 24;
pub const MAX_RESERVE_BPS: u32 = 1_000;
pub const MAX_LATE_FEE_BPS: u32 = 2_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CircleError {
    InvalidConfig = 1,
    NotForming = 2,
    NotActive = 3,
    NotCompleted = 4,
    AlreadyMember = 5,
    NotMember = 6,
    CircleFull = 7,
    JoinsPaused = 8,
    InvalidAmount = 9,
    Overpayment = 10,
    RoundNotOver = 11,
    RoundNotSettled = 12,
    AlreadySettled = 13,
    GraceNotOver = 14,
    NotSlashable = 15,
    Defaulted = 16,
    InsufficientCover = 17,
    AlreadyClaimed = 18,
    NothingToRelease = 19,
}

/// Who receives the pot each round. Only `Fixed` (order set at activation from
/// Turn scores) is implemented; random order is on the roadmap.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PayoutMode {
    Fixed,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Forming = 0,
    Active = 1,
    Completed = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Stellar Asset Contract (or any SEP-41 token) used for every payment.
    pub token: Address,
    /// Amount each member pays every round (token base units).
    pub contribution: i128,
    pub max_members: u32,
    /// Round length in seconds. Soroban exposes ledger time in whole seconds
    /// (Protocol 30 millisecond close times are ledger-header only).
    pub round_secs: u64,
    /// Extra time after a round's deadline before a member counts as in default.
    pub grace_secs: u64,
    /// Cap on the holdback, as a share of the pot. 10_000 = the holdback can
    /// always cover everything a winner still owes (the default and the only
    /// setting where honest members can never lose money to a walk-away).
    pub holdback_bps: u32,
    /// Share of every pot sent to the circle reserve.
    pub reserve_bps: u32,
    /// Fee on a contribution that the reserve or holdback had to cover.
    pub late_fee_bps: u32,
    pub payout_mode: PayoutMode,
    /// What the members call their circle: chama, tanda, susu, chit, ...
    pub local_name: String,
    /// Demo circles may use rounds as short as one minute.
    pub demo: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct State {
    pub status: Status,
    pub current_round: u32,
    pub round_start: u64,
    pub member_count: u32,
    /// Members whose share of the current round is paid or covered.
    pub settled_count: u32,
    /// Tokens collected toward the current round's pot.
    pub pot: i128,
    /// Shared safety net. Goes below zero while it fronts members who have not
    /// yet received their pot (the debt is then taken from that pot). With a
    /// capped holdback it can also end below zero; members share that loss.
    pub reserve: i128,
    pub total_collateral: i128,
    pub total_holdback: i128,
    /// Sum of member debts (all owed to the reserve).
    pub total_debt: i128,
    pub defaulted_count: u32,
    /// Members who have claimed after completion.
    pub claimed_count: u32,
    /// Each good-standing member's share of the final reserve (set once).
    pub reserve_share: Option<i128>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Member {
    /// Order of joining; also this member's muxed-address id. Final once the
    /// circle is active (it shifts down if an earlier member leaves before).
    pub join_index: u32,
    /// Payout round (0-based). Assigned when the circle becomes active.
    pub position: u32,
    /// Snapshot of the member's Turn score when they joined.
    pub score_at_join: u32,
    pub collateral: i128,
    pub held_back: i128,
    /// Owed back to the reserve.
    pub debt: i128,
    /// Paid toward the current round (partial payments accumulate here).
    pub partial: i128,
    /// Bit r set = member paid round r in full themselves.
    pub paid_rounds: u64,
    /// Bit r set = round r was covered by holdback, collateral or reserve.
    pub covered_rounds: u64,
    pub received: bool,
    pub defaulted: bool,
    pub claimed: bool,
}

/// Read-only view of one member for the UI.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberView {
    pub address: Address,
    pub info: Member,
    pub settled_this_round: bool,
    pub owed_this_round: i128,
}
