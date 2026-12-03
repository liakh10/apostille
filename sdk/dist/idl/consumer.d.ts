export declare const CONSUMER_IDL: {
    readonly address: "HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz";
    readonly metadata: {
        readonly name: "consumer";
        readonly version: "0.1.0";
        readonly spec: "0.1.0";
        readonly description: "Example Apostille consumer: pays a bounty only when a sealed answer verifies by CPI";
    };
    readonly instructions: readonly [{
        readonly name: "cancel";
        readonly docs: readonly ["A2-21: nobody showed a receipt by the deadline (a policy nobody can meet): the escrow and the rent back to the creator."];
        readonly discriminator: readonly [232, 219, 223, 41, 219, 236, 220, 190];
        readonly accounts: readonly [{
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
            readonly name: "creator";
            readonly writable: true;
            readonly relations: readonly ["bounty"];
        }];
        readonly args: readonly [];
    }, {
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
        readonly name: "contest";
        readonly docs: readonly ["Anyone shows an earlier receipt of the same question (receipt and proof, no plaintext): it becomes the deciding receipt, unopened,", "so it never pays."];
        readonly discriminator: readonly [218, 11, 35, 94, 201, 156, 120, 251];
        readonly accounts: readonly [{
            readonly name: "bounty";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [98, 111, 117, 110, 116, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "bounty.creator";
                    readonly account: "Bounty";
                }, {
                    readonly kind: "account";
                    readonly path: "bounty.id";
                    readonly account: "Bounty";
                }];
            };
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
        }];
    }, {
        readonly name: "finish";
        readonly docs: readonly ["After the window: the escrow to the claimer if the earliest receipt is an opened yes, else back to the creator. The bounty's", "rent goes back to the creator."];
        readonly discriminator: readonly [67, 74, 170, 132, 125, 233, 182, 37];
        readonly accounts: readonly [{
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
            readonly name: "creator";
            readonly writable: true;
            readonly relations: readonly ["bounty"];
        }, {
            readonly name: "payee";
            readonly writable: true;
        }];
        readonly args: readonly [];
    }, {
        readonly name: "open_bounty";
        readonly docs: readonly ["`verdict`: the exact first text field of a paying answer (1..=32 bytes, e.g. `YES`). `window_slots`: the challenge window, counted", "from the first receipt shown (set it above the notary's merge window so earlier calls are on chain in time).", "`deadline_slots`: if no receipt was shown this long after the opening, the creator may `cancel`."];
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
            readonly name: "require_temperature_zero";
            readonly type: "bool";
        }, {
            readonly name: "window_slots";
            readonly type: "u64";
        }, {
            readonly name: "deadline_slots";
            readonly type: "u64";
        }, {
            readonly name: "lamports";
            readonly type: "u64";
        }];
    }, {
        readonly name: "stage_open";
        readonly docs: readonly ["A staging account for the canonical request and response of the call (request first; its rent comes back at submit)."];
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
    }, {
        readonly name: "submit";
        readonly docs: readonly ["The claimer (signer, its own tab paid the call) opens a receipt of the bounty's question: staged request and response with the", "revealed salt. It becomes the deciding receipt if it is the earliest shown so far; its verdict is read now."];
        readonly discriminator: readonly [88, 166, 102, 181, 162, 127, 170, 48];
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
                    readonly path: "bounty.creator";
                    readonly account: "Bounty";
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
    }, {
        readonly name: "Finished";
        readonly discriminator: readonly [234, 21, 140, 41, 107, 28, 68, 157];
    }, {
        readonly name: "Shown";
        readonly discriminator: readonly [79, 213, 44, 56, 169, 167, 22, 7];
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
    }, {
        readonly code: 6006;
        readonly name: "WindowOver";
        readonly msg: "the challenge window is over";
    }, {
        readonly code: 6007;
        readonly name: "WindowOpen";
        readonly msg: "the challenge window is still open";
    }, {
        readonly code: 6008;
        readonly name: "NotEarlier";
        readonly msg: "not earlier than the receipt already shown";
    }, {
        readonly code: 6009;
        readonly name: "BeforeBounty";
        readonly msg: "the receipt is older than the bounty";
    }, {
        readonly code: 6010;
        readonly name: "NotCancellable";
        readonly msg: "a receipt was shown, or the deadline has not passed";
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
                readonly name: "require_temperature_zero";
                readonly type: "bool";
            }, {
                readonly name: "window_slots";
                readonly type: "u64";
            }, {
                readonly name: "deadline_slots";
                readonly type: "u64";
            }, {
                readonly name: "opened_slot";
                readonly type: "u64";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
            }, {
                readonly name: "shown";
                readonly docs: readonly ["the deciding (earliest) receipt shown so far"];
                readonly type: "bool";
            }, {
                readonly name: "first_shown_slot";
                readonly type: "u64";
            }, {
                readonly name: "best_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "best_leaf";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "best_notary";
                readonly type: "pubkey";
            }, {
                readonly name: "best_yes";
                readonly type: "bool";
            }, {
                readonly name: "best_claimer";
                readonly type: "pubkey";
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
        readonly name: "Finished";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "bounty";
                readonly type: "pubkey";
            }, {
                readonly name: "paid_to";
                readonly type: "pubkey";
            }, {
                readonly name: "yes";
                readonly type: "bool";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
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
            }, {
                readonly name: "reserved";
                readonly docs: readonly ["A2-04/A2-16: lamports of the deposit this notary reserved (cumulative, `reserve`); it settles at most `reserved - charged`"];
                readonly type: "u64";
            }, {
                readonly name: "charged";
                readonly docs: readonly ["lamports this notary settled from the tab"];
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Shown";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "leaf";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "after_slot";
                readonly type: "u64";
            }, {
                readonly name: "batch_seq";
                readonly type: "u64";
            }, {
                readonly name: "leaf_index";
                readonly type: "u32";
            }, {
                readonly name: "opened";
                readonly type: "bool";
            }, {
                readonly name: "yes";
                readonly type: "bool";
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
                readonly docs: readonly ["A2-19: lamports notaries may RESERVE per day (taken at `reserve`; a settle inside a reservation ignores a cap lowered later)."];
                readonly type: "u64";
            }, {
                readonly name: "day";
                readonly type: "u64";
            }, {
                readonly name: "spent_today";
                readonly docs: readonly ["lamports reserved today"];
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
