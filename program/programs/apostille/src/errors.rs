use anchor_lang::prelude::*;

#[error_code]
pub enum ApostilleError {
    #[msg("only the program's upgrade authority may initialise the config")]
    NotUpgradeAuthority,
    #[msg("only the admin may do this")]
    NotAdmin,
    #[msg("a parameter is outside its hard cap")]
    BadParams,
    #[msg("paused: no new tab, top-up or witness")]
    Paused,
    #[msg("the program is closing")]
    Closing,
    #[msg("only while the program is closing")]
    NotClosing,
    #[msg("the root mint is already set")]
    RootMintSet,
    #[msg("not an initialized SPL Token or Token-2022 mint")]
    BadMint,
    #[msg("the measurement is not in the state this needs")]
    MeasurementState,
    #[msg("the notice delay has not passed")]
    TooEarly,
    #[msg("the notary is not in the state this needs")]
    NotaryState,
    #[msg("grade A needs an active measurement; grade B carries none")]
    BadGrade,
    #[msg("not enough witness vouches for a grade A notary")]
    NoQuorum,
    #[msg("this witness already vouched for this notary")]
    AlreadyVouched,
    #[msg("the vouch list is full")]
    VouchesFull,
    #[msg("the batch log account has the wrong owner, size or binding")]
    BadBatchLog,
    #[msg("batch seq must be the notary's next seq")]
    BadSeq,
    #[msg("batch size outside 1..=max_leaves")]
    BadSize,
    #[msg("after slots must satisfy first <= last <= now")]
    BadAfterRange,
    #[msg("the ring slot still holds a batch of an epoch not folded yet: fold it first")]
    FoldFirst,
    #[msg("this batch is not in the notary's ring")]
    NotInRing,
    #[msg("the cosign window of this batch is over")]
    CosignClosed,
    #[msg("this witness already cosigned this batch")]
    AlreadyCosigned,
    #[msg("this batch has its maximum number of cosigns")]
    CosignsFull,
    #[msg("the receipt is not the derived sample leaf of this batch")]
    WrongSample,
    #[msg("the Merkle proof does not lead to the root")]
    BadProof,
    #[msg("malformed APOSTILLE-1 receipt")]
    BadReceipt,
    #[msg("the receipt names another notary or batch")]
    ReceiptMismatch,
    #[msg("the receipt claims a grade above the notary's")]
    GradeAboveNotary,
    #[msg("the receipt's after slot is later than its batch")]
    AfterBeyondBatch,
    #[msg("the notary is faulted: batches from its fault seq on do not verify")]
    FaultedBatch,
    #[msg("the batch left the ring: pass its epoch and an epoch proof")]
    NeedEpoch,
    #[msg("wrong epoch account for this batch")]
    WrongEpoch,
    #[msg("this epoch is not ready to fold (batches missing or cosign window open)")]
    EpochNotReady,
    #[msg("epochs fold in order")]
    EpochOrder,
    #[msg("no Ed25519 instruction where expected")]
    NoSignature,
    #[msg("the Ed25519 instruction is not in the one accepted layout")]
    BadSignatureLayout,
    #[msg("signed by another key")]
    WrongSigner,
    #[msg("the signed message is not the expected one")]
    WrongMessage,
    #[msg("no fault: the evidence is consistent")]
    NoFault,
    #[msg("the notary is already faulted")]
    AlreadyFaulted,
    #[msg("deposit outside the tab limits")]
    BadDeposit,
    #[msg("daily cap below one call's fee")]
    BadCap,
    #[msg("the tab is closing")]
    TabClosing,
    #[msg("the tab is not closing or its close delay has not passed")]
    TabNotClosable,
    #[msg("not the tab's owner")]
    NotTabOwner,
    #[msg("a meter count went backwards")]
    MeterBackwards,
    #[msg("the tab's meter slots are full")]
    MeterFull,
    #[msg("over the holder-exempt quota for today")]
    ExemptQuota,
    #[msg("exempt calls on a tab that is not exempt")]
    NotExempt,
    #[msg("nothing to settle")]
    NothingToSettle,
    #[msg("not a holder account of the root mint owned by the tab owner with enough tokens")]
    NotHolder,
    #[msg("the root mint is not set")]
    NoRootMint,
    #[msg("only the notary's ops payer may draw")]
    NotOpsPayer,
    #[msg("nothing to draw or withdraw")]
    NothingToMove,
    #[msg("not this witness")]
    NotWitness,
    #[msg("live accounts remain: close them first")]
    StillLive,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("this witness may not vouch or cosign (bond, age or leaving)")]
    NotEligible,
    #[msg("not the SlotHashes sysvar, or the seed slot is not in it")]
    BadSlotHashes,
    #[msg("not enough unreserved deposit for this reservation, or over the notary's reservation limit")]
    NoAllowance,
    #[msg("the reservation would pass the tab's daily cap")]
    OverDailyCap,
    #[msg("a batch with no witness budget sooner than batch_slots / 2 after the previous one")]
    FreeBatchTooSoon,
    #[msg("wrong recipient")]
    WrongRecipient,
}
