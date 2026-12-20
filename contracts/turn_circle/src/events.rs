use soroban_sdk::{contractevent, Address};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Joined {
    #[topic]
    pub member: Address,
    pub join_index: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Left {
    #[topic]
    pub member: Address,
    pub refund: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Activated {
    pub start: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contributed {
    #[topic]
    pub member: Address,
    pub round: u32,
    pub amount: i128,
    pub round_complete: bool,
    pub on_time: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Covered {
    #[topic]
    pub member: Address,
    pub round: u32,
    pub amount: i128,
    pub from_holdback: i128,
    pub from_collateral: i128,
    pub from_reserve: i128,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidOut {
    #[topic]
    pub winner: Address,
    pub round: u32,
    pub pot: i128,
    pub to_winner: i128,
    pub holdback: i128,
    pub reserve_cut: i128,
    pub debt_repaid: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Slashed {
    #[topic]
    pub member: Address,
    pub round: u32,
    pub seized: i128,
    pub bad_debt: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HoldbackReleased {
    #[topic]
    pub member: Address,
    pub amount: i128,
    pub debt_repaid: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Completed {
    pub reserve: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub member: Address,
    pub amount: i128,
}
