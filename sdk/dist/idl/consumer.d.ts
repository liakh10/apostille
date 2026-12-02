export declare const CONSUMER_IDL: {
    readonly address: "HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz";
    readonly metadata: {
        readonly name: "consumer";
        readonly version: "0.1.0";
        readonly spec: "0.1.0";
        readonly description: "Example Apostille consumer: pays a bounty only when a sealed answer verifies by CPI";
    };
    readonly instructions: readonly [{
        readonly name: "check";
        readonly docs: readonly ["The same CPI without money: logs what Apostille returned."];
        readonly discriminator: readonly [238, 251, 184, 43, 83, 233, 244, 65];
        readonly accounts: readonly [{
            readonly name: "apostille";
            readonly address: "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym";
        }, {
            readonly name: "config";
        }, {
            readonly name: "notary";
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "epoch";
            readonly optional: true;
        }];
        readonly args: readonly [{
            readonly name: "receipt";
            readonly type: "bytes";
        }, {
            readonly name: "proof";
            readonly type: {
                readonly vec: {
                    readonly array: readonly ["u8", 32];
                };
            };
        }, {
            readonly name: "epoch_proof";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "EpochProof";
                    };
                };
            };
        }];
    }, {
        readonly name: "claim";
        readonly docs: readonly ["Pays the escrow to `claimer` when the sealed answer meets the policy and its staged response (with the revealed `salt`)", "carries the verdict; the bounty's rent goes back to its creator, the stage's to the claimer."];
        readonly discriminator: readonly [62, 198, 214, 193, 213, 159, 108, 210];
        readonly accounts: readonly [{
            readonly name: "claimer";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "tab";
            readonly docs: readonly ["The Apostille tab the sealed call was paid from (its owner must be the claimer)."];
        }, {
            readonly name: "bounty";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [98, 111, 117, 110, 116, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "creator";
                }, {
                    readonly kind: "account";
                    readonly path: "bounty.id";
                    readonly account: "Bounty";
                }];
            };
        }, {
            readonly name: "stage";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [115, 116, 97, 103, 101];
                }, {
                    readonly kind: "account";
                    readonly path: "claimer";
                }, {
                    readonly kind: "account";
                    readonly path: "bounty";
                }];
            };
        }, {
            readonly name: "creator";
            readonly writable: true;
            readonly relations: readonly ["bounty"];
        }, {
            readonly name: "apostille";
            readonly address: "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym";
        }, {
            readonly name: "config";
        }, {
            readonly name: "notary";
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "epoch";
            readonly optional: true;
        }];
        readonly args: readonly [{
            readonly name: "receipt";
            readonly type: "bytes";
        }, {
            readonly name: "proof";
            readonly type: {
                readonly vec: {
                    readonly array: readonly ["u8", 32];
                };
            };
        }, {
            readonly name: "epoch_proof";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "EpochProof";
                    };
                };
            };
        }, {
            readonly name: "salt";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }];
    }, {
        readonly name: "open_bounty";
        readonly docs: readonly ["`verdict`: the bytes the answer must contain (1..=32, e.g. `VERDICT: YES`), matched in the canonical response."];
        readonly discriminator: readonly [70, 22, 252, 7, 127, 88, 222, 198];
        readonly accounts: readonly [{
            readonly name: "creator";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "bounty";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [98, 111, 117, 110, 116, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "creator";
                }, {
                    readonly kind: "arg";
                    readonly path: "id";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "id";
            readonly type: "u64";
        }, {
            readonly name: "model_hash";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "min_grade";
            readonly type: "u8";
        }, {
            readonly name: "min_witnesses";
            readonly type: "u8";
        }, {
            readonly name: "request_commit";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "verdict";
            readonly type: "bytes";
        }, {
            readonly name: "lamports";
            readonly type: "u64";
        }];
    }, {
        readonly name: "stage_open";
        readonly docs: readonly ["A staging account for the canonical request and response of the call (request first; its rent comes back at claim)."];
        readonly discriminator: readonly [41, 9, 126, 139, 3, 148, 177, 177];
        readonly accounts: readonly [{
            readonly name: "claimer";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "bounty";
        }, {
            readonly name: "stage";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [115, 116, 97, 103, 101];
                }, {
                    readonly kind: "account";
                    readonly path: "claimer";
                }, {
                    readonly kind: "account";
                    readonly path: "bounty";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "len";
            readonly type: "u32";
        }, {
            readonly name: "request_len";
            readonly type: "u32";
        }];
    }, {
        readonly name: "stage_write";
        readonly discriminator: readonly [223, 105, 21, 216, 20, 119, 242, 211];
        readonly accounts: readonly [{
            readonly name: "claimer";
            readonly signer: true;
        }, {
            readonly name: "stage";
            readonly writable: true;
        }];
        readonly args: readonly [{
            readonly name: "offset";
            readonly type: "u32";
        }, {
            readonly name: "bytes";
            readonly type: "bytes";
        }];
    }];
    readonly accounts: readonly [{
        readonly name: "Bounty";
        readonly discriminator: readonly [237, 16, 105, 198, 19, 69, 242, 234];
    }, {
        readonly name: "Stage";
        readonly discriminator: readonly [128, 95, 240, 157, 209, 159, 69, 179];
    }];
    readonly events: readonly [{
        readonly name: "Checked";
        readonly discriminator: readonly [104, 222, 171, 109, 20, 227, 82, 102];
    }];
    readonly errors: readonly [{
        readonly code: 6000;
        readonly name: "NoReturn";
        readonly msg: "no return data from the Apostille program";
    }, {
        readonly code: 6001;
        readonly name: "Policy";
        readonly msg: "the receipt does not meet this bounty's policy";
    }, {
        readonly code: 6002;
        readonly name: "NotClaimersTab";
        readonly msg: "the sealed call was not paid from the claimer's own tab";
    }, {
        readonly code: 6003;
        readonly name: "WrongResponse";
        readonly msg: "the staged response does not match the receipt's response commit";
    }, {
        readonly code: 6004;
        readonly name: "NoVerdict";
        readonly msg: "the response does not carry the expected verdict";
    }, {
        readonly code: 6005;
        readonly name: "BadStage";
        readonly msg: "stage size or write out of range";
    }];
    readonly types: readonly [{
        readonly name: "Bounty";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "creator";
                readonly type: "pubkey";
            }, {
                readonly name: "id";
                readonly type: "u64";
            }, {
                readonly name: "model_hash";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "min_grade";
                readonly type: "u8";
            }, {
                readonly name: "min_witnesses";
                readonly type: "u8";
            }, {
                readonly name: "request_commit";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "verdict";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "verdict_len";
                readonly type: "u8";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "Checked";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "leaf";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "batch_seq";
                readonly type: "u64";
            }, {
                readonly name: "grade";
                readonly type: "u8";
            }, {
                readonly name: "witnesses";
                readonly type: "u8";
            }, {
                readonly name: "signers_bond";
                readonly type: "u64";
            }, {
                readonly name: "via_epoch";
                readonly type: "bool";
            }];
        };
    }, {
        readonly name: "EpochProof";
        readonly docs: readonly ["An epoch hop for `verify` when the batch has left the ring."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "batch_size";
                readonly type: "u32";
            }, {
                readonly name: "posted_slot";
                readonly type: "u64";
            }, {
                readonly name: "cosigns";
                readonly type: "u8";
            }, {
                readonly name: "signers_hash";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "path";
                readonly type: {
                    readonly vec: {
                        readonly array: readonly ["u8", 32];
                    };
                };
            }];
        };
    }, {
        readonly name: "Meter";
        readonly docs: readonly ["A notary's cumulative meter on a tab (CONTRACT §8): settles carry cumulative counts, so a replay moves nothing."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly docs: readonly ["notary index + 1 (0 = empty slot)"];
                readonly type: "u32";
            }, {
                readonly name: "paid";
                readonly type: "u64";
            }, {
                readonly name: "exempt";
                readonly type: "u64";
            }, {
                readonly name: "tokens_in";
                readonly type: "u64";
            }, {
                readonly name: "tokens_out";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Stage";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "owner";
                readonly type: "pubkey";
            }, {
                readonly name: "request_len";
                readonly type: "u32";
            }, {
                readonly name: "data";
                readonly type: "bytes";
            }];
        };
    }, {
        readonly name: "Tab";
        readonly docs: readonly ["`[\"tab\", owner, id u64]`: a prepaid tab in SOL. Lamports = rent + deposit - settled, always."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "owner";
                readonly type: "pubkey";
            }, {
                readonly name: "id";
                readonly type: "u64";
            }, {
                readonly name: "mint";
                readonly docs: readonly ["Zero = SOL (USDC vaults are phase 1.5)."];
                readonly type: "pubkey";
            }, {
                readonly name: "deposit";
                readonly type: "u64";
            }, {
                readonly name: "settled";
                readonly type: "u64";
            }, {
                readonly name: "fee";
                readonly docs: readonly ["Lamports per call, snapshotted at open (a settle charges min(this, the config's))."];
                readonly type: "u64";
            }, {
                readonly name: "session_key_hash";
                readonly docs: readonly ["sha256(session public key): the gateway checks tab tokens against it."];
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "daily_cap";
                readonly type: "u64";
            }, {
                readonly name: "day";
                readonly type: "u64";
            }, {
                readonly name: "spent_today";
                readonly type: "u64";
            }, {
                readonly name: "min_grade";
                readonly docs: readonly ["AP-11: only notaries of at least this grade settle this tab (chosen at open; 1 = A by default in clients once A exists)."];
                readonly type: "u8";
            }, {
                readonly name: "close_at";
                readonly docs: readonly ["0 = open; else the slot from which `close_tab` runs."];
                readonly type: "u64";
            }, {
                readonly name: "opened_slot";
                readonly type: "u64";
            }, {
                readonly name: "meters";
                readonly type: {
                    readonly array: readonly [{
                        readonly defined: {
                            readonly name: "Meter";
                        };
                    }, 4];
                };
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }];
};
