export declare const APOSTILLE_IDL: {
    readonly address: "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym";
    readonly metadata: {
        readonly name: "apostille";
        readonly version: "0.1.0";
        readonly spec: "0.1.0";
        readonly description: "Apostille: an AI-call notary. Batches of sealed-call receipts anchored as Merkle roots, witnessed, provable faults paid from the Fidelity Fund, tabs metered per call, and verify by CPI";
    };
    readonly instructions: readonly [{
        readonly name: "activate_measurement";
        readonly docs: readonly ["Permissionless once the notice has passed."];
        readonly discriminator: readonly [130, 73, 198, 225, 178, 6, 145, 118];
        readonly accounts: readonly [{
            readonly name: "measurement";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [109, 101, 97, 115, 117, 114, 101, 109, 101, 110, 116];
                }, {
                    readonly kind: "account";
                    readonly path: "measurement.digest";
                    readonly account: "Measurement";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "activate_notary";
        readonly docs: readonly ["Permissionless: after the notice; for grade A also an active measurement and the quorum (`vouch_quorum` vouches weighing", "`vouch_quorum_bond`, one of them a genesis witness while `genesis_required`)."];
        readonly discriminator: readonly [140, 172, 102, 122, 235, 172, 64, 185];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "measurement";
            readonly optional: true;
        }];
        readonly args: readonly [];
    }, {
        readonly name: "claim_witness";
        readonly docs: readonly ["The witness's earnings to its owner."];
        readonly discriminator: readonly [113, 195, 245, 217, 182, 2, 32, 220];
        readonly accounts: readonly [{
            readonly name: "key";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "key";
                }];
            };
        }, {
            readonly name: "owner";
            readonly writable: true;
            readonly relations: readonly ["witness"];
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_begin";
        readonly docs: readonly ["No new tab, top-up, witness, notary, measurement or batch from now on; tabs close at once to their owners."];
        readonly discriminator: readonly [161, 49, 64, 17, 104, 205, 191, 182];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_config";
        readonly docs: readonly ["While closing, once no tab, witness, notary, epoch or measurement is left: every pool and the config to the dev. The program", "then owns nothing."];
        readonly discriminator: readonly [145, 9, 72, 157, 95, 125, 61, 85];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "treasury";
            readonly writable: true;
        }, {
            readonly name: "dev";
            readonly writable: true;
            readonly relations: readonly ["config"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_epoch";
        readonly docs: readonly ["While closing: an epoch, rent to whoever folded it."];
        readonly discriminator: readonly [13, 87, 7, 133, 109, 14, 83, 25];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "epoch";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [101, 112, 111, 99, 104];
                }, {
                    readonly kind: "account";
                    readonly path: "epoch.notary";
                    readonly account: "Epoch";
                }, {
                    readonly kind: "account";
                    readonly path: "epoch.n";
                    readonly account: "Epoch";
                }];
            };
        }, {
            readonly name: "payer";
            readonly writable: true;
            readonly relations: readonly ["epoch"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_holder";
        readonly docs: readonly ["The owner drops its exemption record, or the admin while closing: rent to whoever paid it."];
        readonly discriminator: readonly [88, 22, 239, 228, 245, 64, 37, 78];
        readonly accounts: readonly [{
            readonly name: "authority";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "holder";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [104, 111, 108, 100, 101, 114];
                }, {
                    readonly kind: "account";
                    readonly path: "holder.owner";
                    readonly account: "Holder";
                }];
            };
        }, {
            readonly name: "payer";
            readonly writable: true;
            readonly relations: readonly ["holder"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_measurement";
        readonly docs: readonly ["While closing: a measurement, rent to whoever proposed it."];
        readonly discriminator: readonly [14, 159, 203, 134, 11, 220, 52, 137];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "measurement";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [109, 101, 97, 115, 117, 114, 101, 109, 101, 110, 116];
                }, {
                    readonly kind: "account";
                    readonly path: "measurement.digest";
                    readonly account: "Measurement";
                }];
            };
        }, {
            readonly name: "payer";
            readonly writable: true;
            readonly relations: readonly ["measurement"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_notary";
        readonly docs: readonly ["While closing: a notary and its BatchLog; its bond and ops earnings to its ops payer, the rents to whoever paid them."];
        readonly discriminator: readonly [152, 70, 99, 36, 147, 6, 41, 4];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "ops_payer";
            readonly writable: true;
            readonly relations: readonly ["notary"];
        }, {
            readonly name: "batch_log";
            readonly writable: true;
        }, {
            readonly name: "payer";
            readonly writable: true;
            readonly relations: readonly ["notary"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_tab";
        readonly docs: readonly ["Permissionless once the close timer ran out, or at once while the program is closing: what the tab holds and its rent go", "to the owner."];
        readonly discriminator: readonly [50, 190, 117, 26, 0, 101, 166, 239];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "owner";
            readonly writable: true;
            readonly relations: readonly ["tab"];
        }];
        readonly args: readonly [];
    }, {
        readonly name: "close_witness";
        readonly docs: readonly ["A witness leaves (its key signs, `witness_unbond` slots after `request_leave`), or the admin closes it while closing: its", "earnings, bond and rent to its owner."];
        readonly discriminator: readonly [154, 67, 45, 34, 197, 14, 71, 159];
        readonly accounts: readonly [{
            readonly name: "authority";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "witness";
                }];
            };
        }, {
            readonly name: "owner";
            readonly writable: true;
            readonly relations: readonly ["witness"];
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }];
        readonly args: readonly [];
    }, {
        readonly name: "cosign";
        readonly docs: readonly ["A witness cosigns batch `seq` within `cosign_window`, showing the receipt at the sample index derived from the root and its key", "(proof it fetched the batch data). The first `cosign_k` cosigners each earn budget / cosign_k of the batch's witness budget", "(AP-26: fees this notary actually settled since its previous batch)."];
        readonly discriminator: readonly [115, 68, 98, 240, 148, 209, 83, 54];
        readonly accounts: readonly [{
            readonly name: "key";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "key";
                }];
            };
        }, {
            readonly name: "notary";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
            readonly writable: true;
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }, {
            readonly name: "slot_hashes";
        }];
        readonly args: readonly [{
            readonly name: "seq";
            readonly type: "u64";
        }, {
            readonly name: "receipt";
            readonly type: "bytes";
        }, {
            readonly name: "proof";
            readonly type: {
                readonly vec: {
                    readonly array: readonly ["u8", 32];
                };
            };
        }];
    }, {
        readonly name: "draw_ops";
        readonly docs: readonly ["The notary's ops payer draws its ops earnings (not the bond), unless the notary is faulted."];
        readonly discriminator: readonly [4, 0, 58, 157, 220, 125, 9, 190];
        readonly accounts: readonly [{
            readonly name: "ops_payer";
            readonly writable: true;
            readonly signer: true;
            readonly relations: readonly ["notary"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }];
        readonly args: readonly [{
            readonly name: "amount";
            readonly type: "u64";
        }];
    }, {
        readonly name: "end_genesis";
        readonly docs: readonly ["The genesis rule ends for good."];
        readonly discriminator: readonly [91, 51, 59, 63, 254, 69, 54, 188];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "fold_epoch";
        readonly docs: readonly ["Permissionless crank: epoch `n` of a notary (batches [n*E, (n+1)*E), all still in the ring, their cosign windows over) folds", "into one RFC 6962 root of batch leaves. The caller pays the epoch's rent (back to it at close)."];
        readonly discriminator: readonly [235, 15, 95, 160, 174, 220, 233, 23];
        readonly accounts: readonly [{
            readonly name: "payer";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "epoch";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [101, 112, 111, 99, 104];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }, {
                    readonly kind: "arg";
                    readonly path: "n";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "n";
            readonly type: "u64";
        }];
    }, {
        readonly name: "free_meter";
        readonly docs: readonly ["Permissionless (A2-05): frees a tab's meter slot held by a faulted notary, or by a retired one after `retire_settle_slots`."];
        readonly discriminator: readonly [68, 201, 176, 201, 142, 139, 173, 109];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "init_config";
        readonly docs: readonly ["The program's upgrade authority makes the config (launch parameters, CONTRACT §2) and the four pools; it becomes admin and dev.", "`domain`: the cluster's genesis hash (A2-09: every signed message carries it, so none counts on another cluster)."];
        readonly discriminator: readonly [23, 235, 115, 232, 168, 96, 1, 231];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "treasury";
            readonly writable: true;
        }, {
            readonly name: "program_data";
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "domain";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }];
    }, {
        readonly name: "notary_status";
        readonly docs: readonly ["Read-only, free, for other programs (the stable external interface): a notary's status as return data (`NotaryStatus`), so", "nobody reads the Notary account's offsets. Check the return data's program id, as with `verify`."];
        readonly discriminator: readonly [195, 173, 111, 188, 160, 172, 251, 144];
        readonly accounts: readonly [{
            readonly name: "notary";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }];
        readonly args: readonly [];
        readonly returns: {
            readonly defined: {
                readonly name: "NotaryStatus";
            };
        };
    }, {
        readonly name: "open_tab";
        readonly docs: readonly ["A prepaid SOL tab. The fee per call is snapshotted; `session_key_hash` = sha256(session public key) for tab tokens;", "`min_grade`: only notaries of this grade or above settle it (AP-11)."];
        readonly discriminator: readonly [76, 59, 11, 59, 218, 58, 30, 59];
        readonly accounts: readonly [{
            readonly name: "owner";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "owner";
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
            readonly name: "deposit";
            readonly type: "u64";
        }, {
            readonly name: "session_key_hash";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "daily_cap";
            readonly type: "u64";
        }, {
            readonly name: "min_grade";
            readonly type: "u8";
        }];
    }, {
        readonly name: "post_batch";
        readonly docs: readonly ["Batch `seq` (the notary's next) is posted exactly as the notary's signed head (its Ed25519 instruction right before this", "one): the RFC 6962 root of `size` receipt leaves whose after slots span [first_after_slot, last_after_slot]. Any payer submits", "it (the enclave key never signs a transaction). The leaves are in the log store before this (witnesses refuse to cosign", "otherwise)."];
        readonly discriminator: readonly [172, 123, 234, 102, 14, 213, 76, 36];
        readonly accounts: readonly [{
            readonly name: "payer";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
            readonly writable: true;
        }, {
            readonly name: "instructions";
        }];
        readonly args: readonly [{
            readonly name: "seq";
            readonly type: "u64";
        }, {
            readonly name: "root";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "size";
            readonly type: "u32";
        }, {
            readonly name: "first_after_slot";
            readonly type: "u64";
        }, {
            readonly name: "last_after_slot";
            readonly type: "u64";
        }];
    }, {
        readonly name: "propose_measurement";
        readonly docs: readonly ["A reproducible enclave build, active after `measurement_delay` (public notice)."];
        readonly discriminator: readonly [163, 57, 23, 122, 245, 229, 203, 251];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly writable: true;
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "measurement";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [109, 101, 97, 115, 117, 114, 101, 109, 101, 110, 116];
                }, {
                    readonly kind: "arg";
                    readonly path: "digest";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "digest";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "platform";
            readonly type: "u8";
        }, {
            readonly name: "source_commit";
            readonly type: {
                readonly array: readonly ["u8", 20];
            };
        }, {
            readonly name: "build_hash";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }];
    }, {
        readonly name: "propose_notary";
        readonly docs: readonly ["A notary key with its grade (B: no measurement; A / A+: a proposed or active measurement), the attestation quote's hash, its", "ops payer, and its BatchLog (created by the client just before, owner this program, `batch_log_space()` bytes). Active after", "`notary_delay` and, for grade A, `vouch_quorum` witness vouches."];
        readonly discriminator: readonly [4, 224, 151, 172, 253, 210, 137, 196];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly writable: true;
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "arg";
                    readonly path: "key";
                }];
            };
        }, {
            readonly name: "batch_log";
            readonly writable: true;
        }, {
            readonly name: "measurement";
            readonly optional: true;
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "key";
            readonly type: "pubkey";
        }, {
            readonly name: "grade";
            readonly type: "u8";
        }, {
            readonly name: "measurement";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "quote_hash";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "ops_payer";
            readonly type: "pubkey";
        }];
    }, {
        readonly name: "prove_equivocation";
        readonly docs: readonly ["Two heads the notary signed for one seq with different (size, root) (two Ed25519 instructions right before this one: head a,", "then head b), or one head (`b` none, its Ed25519 instruction right before) whose (size, root) contradicts the batch on chain."];
        readonly discriminator: readonly [132, 143, 67, 207, 63, 146, 173, 92];
        readonly accounts: readonly [{
            readonly name: "prover";
            readonly signer: true;
        }, {
            readonly name: "recipient";
            readonly writable: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "instructions";
        }, {
            readonly name: "epoch";
            readonly docs: readonly ["The batch's epoch when the batch left the ring (FZ-10)."];
            readonly optional: true;
        }];
        readonly args: readonly [{
            readonly name: "seq";
            readonly type: "u64";
        }, {
            readonly name: "a";
            readonly type: {
                readonly defined: {
                    readonly name: "Head";
                };
            };
        }, {
            readonly name: "b";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "Head";
                    };
                };
            };
        }, {
            readonly name: "old";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "OldBatch";
                    };
                };
            };
        }];
    }, {
        readonly name: "prove_late";
        readonly docs: readonly ["The notary promised (`seq`, `index`, `leaf`) at `issue_slot` (Ed25519 signature over the promise message right before this", "instruction), and batch `seq` is not on chain `max_merge_slots` after the issue slot, or was posted later than that, or the", "issue slot is in the future."];
        readonly discriminator: readonly [23, 108, 88, 2, 230, 180, 67, 15];
        readonly accounts: readonly [{
            readonly name: "prover";
            readonly signer: true;
        }, {
            readonly name: "recipient";
            readonly writable: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "instructions";
        }, {
            readonly name: "epoch";
            readonly docs: readonly ["The batch's epoch when the batch left the ring (FZ-10)."];
            readonly optional: true;
        }];
        readonly args: readonly [{
            readonly name: "seq";
            readonly type: "u64";
        }, {
            readonly name: "index";
            readonly type: "u32";
        }, {
            readonly name: "leaf";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "issue_slot";
            readonly type: "u64";
        }, {
            readonly name: "old";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "OldBatch";
                    };
                };
            };
        }];
    }, {
        readonly name: "prove_omission";
        readonly docs: readonly ["The notary promised `leaf` at (`seq`, `index`) at `issue_slot` (its Ed25519 signature over the promise message is the", "instruction right before this one), but batch `seq` on chain has fewer than index + 1 leaves, or holds `other` != `leaf` at", "`index` (with its proof).", "A batch that left the ring is shown through its epoch (`old` + the epoch account, FZ-10)."];
        readonly discriminator: readonly [166, 76, 153, 248, 57, 173, 15, 117];
        readonly accounts: readonly [{
            readonly name: "prover";
            readonly signer: true;
        }, {
            readonly name: "recipient";
            readonly writable: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "batch_log";
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "instructions";
        }, {
            readonly name: "epoch";
            readonly docs: readonly ["The batch's epoch when the batch left the ring (FZ-10)."];
            readonly optional: true;
        }];
        readonly args: readonly [{
            readonly name: "seq";
            readonly type: "u64";
        }, {
            readonly name: "index";
            readonly type: "u32";
        }, {
            readonly name: "leaf";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "issue_slot";
            readonly type: "u64";
        }, {
            readonly name: "other";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "proof";
            readonly type: {
                readonly vec: {
                    readonly array: readonly ["u8", 32];
                };
            };
        }, {
            readonly name: "old";
            readonly type: {
                readonly option: {
                    readonly defined: {
                        readonly name: "OldBatch";
                    };
                };
            };
        }];
    }, {
        readonly name: "refresh_exempt";
        readonly docs: readonly ["The tab owner (signer, A2-02: nobody else re-points it) shows its token account of the root mint holding at least", "`holder_min` whole tokens: the owner's one exemption (`[\"holder\", owner]`, AP-13: one bag, one quota) points at this tab until", "now + `exempt_slots`. The token account is passed explicitly (no account scans). The owner pays the record's rent the first time."];
        readonly discriminator: readonly [0, 42, 73, 178, 209, 139, 172, 219];
        readonly accounts: readonly [{
            readonly name: "payer";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "holder";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [104, 111, 108, 100, 101, 114];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "token_account";
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [];
    }, {
        readonly name: "register_witness";
        readonly docs: readonly ["Anyone registers a witness key with a bond of at least `witness_bond` (held in the witness account); `owner` receives its", "earnings and, after `request_leave` and `witness_unbond` slots, its bond."];
        readonly discriminator: readonly [15, 169, 176, 40, 255, 146, 11, 147];
        readonly accounts: readonly [{
            readonly name: "key";
            readonly writable: true;
            readonly signer: true;
        }, {
            readonly name: "owner_account";
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "key";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "owner";
            readonly type: "pubkey";
        }, {
            readonly name: "bond";
            readonly type: "u64";
        }];
    }, {
        readonly name: "request_close";
        readonly docs: readonly ["The owner starts the close timer: `close_tab` after `close_delay` (a final settle may land in the window)."];
        readonly discriminator: readonly [82, 168, 167, 86, 14, 15, 199, 180];
        readonly accounts: readonly [{
            readonly name: "owner";
            readonly signer: true;
            readonly relations: readonly ["tab"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "owner";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "request_leave";
        readonly docs: readonly ["The witness stops serving (no more cosigns or vouches); `close_witness` by its key after `witness_unbond` slots."];
        readonly discriminator: readonly [25, 112, 92, 69, 219, 248, 146, 134];
        readonly accounts: readonly [{
            readonly name: "key";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "key";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "reserve";
        readonly docs: readonly ["A2-04/A2-16: a notary reserves part of a tab's deposit for the calls it admits (its signed cumulative reservation, the Ed25519", "instruction right before this one, submitted by any payer): only from the deposit no other notary holds. A settle never moves", "more than the notary's unspent reservation, so each notary admits calls only up to what is reserved for it. A notary's unspent", "reservation is at most RESERVE_MAX_CALLS calls' worth (FZ-17); reservations of a day stay within the tab's daily cap (A2-19)."];
        readonly discriminator: readonly [92, 99, 244, 209, 28, 65, 213, 157];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "instructions";
        }];
        readonly args: readonly [{
            readonly name: "reserved";
            readonly type: "u64";
        }];
    }, {
        readonly name: "retire_measurement";
        readonly discriminator: readonly [117, 174, 182, 13, 212, 162, 55, 246];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "measurement";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [109, 101, 97, 115, 117, 114, 101, 109, 101, 110, 116];
                }, {
                    readonly kind: "account";
                    readonly path: "measurement.digest";
                    readonly account: "Measurement";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "retire_notary";
        readonly docs: readonly ["No more batches from this notary; its final settles only within `retire_settle_slots` (A2-07); its unassigned witness accrual", "goes to the treasury (no batch of it will ever carry a budget). Its posted batches keep verifying, its promises stay provable."];
        readonly discriminator: readonly [108, 186, 233, 216, 137, 7, 67, 153];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }, {
            readonly name: "treasury";
            readonly writable: true;
        }];
        readonly args: readonly [];
    }, {
        readonly name: "set_dev";
        readonly discriminator: readonly [15, 184, 173, 46, 126, 164, 22, 131];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }];
        readonly args: readonly [{
            readonly name: "dev";
            readonly type: "pubkey";
        }];
    }, {
        readonly name: "set_genesis_witness";
        readonly docs: readonly ["AP-15 bootstrap: the admin names a launch witness (no age needed to vouch; a grade A quorum must hold one while", "`genesis_required`)."];
        readonly discriminator: readonly [67, 61, 76, 217, 7, 5, 203, 41];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "witness";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "set_params";
        readonly docs: readonly ["New parameters inside the hard caps. A tab keeps its fee from its opening (a cut reaches it, a rise does not); a notary keeps", "its epoch length and merge window from its proposal."];
        readonly discriminator: readonly [27, 234, 178, 52, 147, 2, 187, 141];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }];
        readonly args: readonly [{
            readonly name: "params";
            readonly type: {
                readonly defined: {
                    readonly name: "Params";
                };
            };
        }];
    }, {
        readonly name: "set_paused";
        readonly docs: readonly ["bit 0: no new tab or top-up; bit 1: no new witness. Settles, closes, cosigns, faults and verify never pause."];
        readonly discriminator: readonly [91, 60, 125, 192, 176, 225, 166, 218];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }];
        readonly args: readonly [{
            readonly name: "paused";
            readonly type: "u8";
        }];
    }, {
        readonly name: "set_root_mint";
        readonly docs: readonly ["$APOSTILLE for the holder exemption; once."];
        readonly discriminator: readonly [44, 41, 83, 247, 144, 198, 174, 89];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "mint";
        }];
        readonly args: readonly [];
    }, {
        readonly name: "set_tab";
        readonly docs: readonly ["A new session key (tokens of the old one stop working at the gateway) and daily cap."];
        readonly discriminator: readonly [42, 38, 165, 211, 71, 210, 189, 101];
        readonly accounts: readonly [{
            readonly name: "owner";
            readonly signer: true;
            readonly relations: readonly ["tab"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "owner";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }];
        readonly args: readonly [{
            readonly name: "session_key_hash";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }, {
            readonly name: "daily_cap";
            readonly type: "u64";
        }];
    }, {
        readonly name: "settle";
        readonly docs: readonly ["The notary's signed cumulative meter on a tab (the Ed25519 instruction right before this one, over the settle message bound to", "the tab's generation), submitted by any payer: paid calls up to what the deposit, the daily cap and `max_settle` allow (the rest", "stays unsettled for a later settle), exempt calls within the owner's daily quota (the owner's `holder` account as remaining", "account 0), token counts. Only an active or retired notary of at least the tab's `min_grade`. The amount splits: ops to the", "notary (bond first), witnesses, Fidelity Fund, treasury. A replayed message moves nothing."];
        readonly discriminator: readonly [175, 42, 185, 87, 144, 131, 102, 212];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "tab.owner";
                    readonly account: "Tab";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "witness_pool";
            readonly writable: true;
        }, {
            readonly name: "fidelity";
            readonly writable: true;
        }, {
            readonly name: "treasury";
            readonly writable: true;
        }, {
            readonly name: "instructions";
        }];
        readonly args: readonly [{
            readonly name: "paid_calls";
            readonly type: "u64";
        }, {
            readonly name: "exempt_calls";
            readonly type: "u64";
        }, {
            readonly name: "tokens_in";
            readonly type: "u64";
        }, {
            readonly name: "tokens_out";
            readonly type: "u64";
        }, {
            readonly name: "meter_root";
            readonly type: {
                readonly array: readonly ["u8", 32];
            };
        }];
    }, {
        readonly name: "top_up";
        readonly discriminator: readonly [236, 225, 96, 9, 60, 106, 77, 208];
        readonly accounts: readonly [{
            readonly name: "owner";
            readonly writable: true;
            readonly signer: true;
            readonly relations: readonly ["tab"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "tab";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [116, 97, 98];
                }, {
                    readonly kind: "account";
                    readonly path: "owner";
                }, {
                    readonly kind: "account";
                    readonly path: "tab.id";
                    readonly account: "Tab";
                }];
            };
        }, {
            readonly name: "system_program";
            readonly address: "11111111111111111111111111111111";
        }];
        readonly args: readonly [{
            readonly name: "amount";
            readonly type: "u64";
        }];
    }, {
        readonly name: "verify";
        readonly docs: readonly ["Read-only, free: the receipt's leaf is in batch `seq` of its notary (one hop while the ring holds the batch, else through the", "batch's epoch with `epoch_proof`). Returns `VerifyResult` as return data. Fails on a faulted notary's batches from its fault seq", "on, unknown batches, a grade above the notary's, an after slot later than the batch, or a bad proof."];
        readonly discriminator: readonly [133, 161, 141, 48, 120, 198, 88, 150];
        readonly accounts: readonly [{
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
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
        readonly returns: {
            readonly defined: {
                readonly name: "VerifyResult";
            };
        };
    }, {
        readonly name: "vouch_notary";
        readonly docs: readonly ["A witness vouches it checked the notary's attestation quote off chain (CONTRACT §5). AP-15: only a witness serving with at", "least `vouch_min_bond` and (unless genesis) `vouch_age` slots of age; its vouch weighs min(bond, vouch_weight_cap)."];
        readonly discriminator: readonly [237, 15, 69, 199, 23, 234, 187, 245];
        readonly accounts: readonly [{
            readonly name: "key";
            readonly signer: true;
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "witness";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [119, 105, 116, 110, 101, 115, 115];
                }, {
                    readonly kind: "account";
                    readonly path: "key";
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "withdraw_bond";
        readonly docs: readonly ["The bond back to the ops payer `unbond_slots` after the notary retired (never once faulted)."];
        readonly discriminator: readonly [222, 199, 141, 31, 188, 93, 155, 40];
        readonly accounts: readonly [{
            readonly name: "ops_payer";
            readonly writable: true;
            readonly signer: true;
            readonly relations: readonly ["notary"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "notary";
            readonly writable: true;
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [110, 111, 116, 97, 114, 121];
                }, {
                    readonly kind: "account";
                    readonly path: "notary";
                }];
            };
        }];
        readonly args: readonly [];
    }, {
        readonly name: "withdraw_treasury";
        readonly docs: readonly ["The treasury's free lamports to the dev."];
        readonly discriminator: readonly [40, 63, 122, 158, 144, 216, 83, 96];
        readonly accounts: readonly [{
            readonly name: "admin";
            readonly signer: true;
            readonly relations: readonly ["config"];
        }, {
            readonly name: "config";
            readonly pda: {
                readonly seeds: readonly [{
                    readonly kind: "const";
                    readonly value: readonly [99, 111, 110, 102, 105, 103];
                }];
            };
        }, {
            readonly name: "treasury";
            readonly writable: true;
        }, {
            readonly name: "dev";
            readonly writable: true;
            readonly relations: readonly ["config"];
        }];
        readonly args: readonly [];
    }];
    readonly accounts: readonly [{
        readonly name: "BatchLog";
        readonly discriminator: readonly [26, 69, 38, 134, 132, 11, 186, 78];
    }, {
        readonly name: "Config";
        readonly discriminator: readonly [155, 12, 170, 224, 30, 250, 204, 130];
    }, {
        readonly name: "Epoch";
        readonly discriminator: readonly [93, 83, 120, 89, 151, 138, 152, 108];
    }, {
        readonly name: "Holder";
        readonly discriminator: readonly [37, 121, 1, 40, 55, 46, 199, 157];
    }, {
        readonly name: "Measurement";
        readonly discriminator: readonly [102, 58, 48, 155, 68, 220, 172, 169];
    }, {
        readonly name: "Notary";
        readonly discriminator: readonly [111, 38, 1, 164, 168, 121, 0, 25];
    }, {
        readonly name: "Pool";
        readonly discriminator: readonly [241, 154, 109, 4, 17, 177, 109, 188];
    }, {
        readonly name: "Tab";
        readonly discriminator: readonly [194, 242, 40, 53, 214, 169, 9, 172];
    }, {
        readonly name: "Witness";
        readonly discriminator: readonly [104, 26, 157, 218, 145, 21, 83, 28];
    }];
    readonly events: readonly [{
        readonly name: "BatchPosted";
        readonly discriminator: readonly [154, 80, 3, 154, 143, 131, 227, 239];
    }, {
        readonly name: "ConfigInit";
        readonly discriminator: readonly [116, 221, 165, 57, 114, 22, 241, 227];
    }, {
        readonly name: "Cosigned";
        readonly discriminator: readonly [95, 224, 218, 135, 231, 32, 38, 116];
    }, {
        readonly name: "EpochFolded";
        readonly discriminator: readonly [237, 197, 21, 141, 3, 71, 77, 100];
    }, {
        readonly name: "FaultProven";
        readonly discriminator: readonly [172, 112, 187, 131, 69, 183, 194, 48];
    }, {
        readonly name: "MeasurementEvent";
        readonly discriminator: readonly [16, 115, 43, 77, 37, 237, 219, 92];
    }, {
        readonly name: "NotaryEvent";
        readonly discriminator: readonly [228, 21, 183, 252, 127, 182, 107, 124];
    }, {
        readonly name: "NotaryMoney";
        readonly discriminator: readonly [70, 150, 59, 246, 94, 127, 108, 107];
    }, {
        readonly name: "ParamsSet";
        readonly discriminator: readonly [57, 111, 33, 252, 120, 76, 98, 245];
    }, {
        readonly name: "PoolMoved";
        readonly discriminator: readonly [246, 230, 8, 27, 176, 141, 94, 86];
    }, {
        readonly name: "Reserved";
        readonly discriminator: readonly [113, 14, 94, 126, 13, 203, 14, 65];
    }, {
        readonly name: "Settled";
        readonly discriminator: readonly [232, 210, 40, 17, 142, 124, 145, 238];
    }, {
        readonly name: "TabEvent";
        readonly discriminator: readonly [0, 15, 182, 150, 212, 170, 26, 168];
    }, {
        readonly name: "Verified";
        readonly discriminator: readonly [102, 108, 247, 112, 212, 132, 41, 71];
    }, {
        readonly name: "WitnessEvent";
        readonly discriminator: readonly [99, 84, 121, 35, 194, 16, 16, 203];
    }];
    readonly errors: readonly [{
        readonly code: 6000;
        readonly name: "NotUpgradeAuthority";
        readonly msg: "only the program's upgrade authority may initialise the config";
    }, {
        readonly code: 6001;
        readonly name: "NotAdmin";
        readonly msg: "only the admin may do this";
    }, {
        readonly code: 6002;
        readonly name: "BadParams";
        readonly msg: "a parameter is outside its hard cap";
    }, {
        readonly code: 6003;
        readonly name: "Paused";
        readonly msg: "paused: no new tab, top-up or witness";
    }, {
        readonly code: 6004;
        readonly name: "Closing";
        readonly msg: "the program is closing";
    }, {
        readonly code: 6005;
        readonly name: "NotClosing";
        readonly msg: "only while the program is closing";
    }, {
        readonly code: 6006;
        readonly name: "RootMintSet";
        readonly msg: "the root mint is already set";
    }, {
        readonly code: 6007;
        readonly name: "BadMint";
        readonly msg: "not an initialized SPL Token or Token-2022 mint";
    }, {
        readonly code: 6008;
        readonly name: "MeasurementState";
        readonly msg: "the measurement is not in the state this needs";
    }, {
        readonly code: 6009;
        readonly name: "TooEarly";
        readonly msg: "the notice delay has not passed";
    }, {
        readonly code: 6010;
        readonly name: "NotaryState";
        readonly msg: "the notary is not in the state this needs";
    }, {
        readonly code: 6011;
        readonly name: "BadGrade";
        readonly msg: "grade A needs an active measurement; grade B carries none";
    }, {
        readonly code: 6012;
        readonly name: "NoQuorum";
        readonly msg: "not enough witness vouches for a grade A notary";
    }, {
        readonly code: 6013;
        readonly name: "AlreadyVouched";
        readonly msg: "this witness already vouched for this notary";
    }, {
        readonly code: 6014;
        readonly name: "VouchesFull";
        readonly msg: "the vouch list is full";
    }, {
        readonly code: 6015;
        readonly name: "BadBatchLog";
        readonly msg: "the batch log account has the wrong owner, size or binding";
    }, {
        readonly code: 6016;
        readonly name: "BadSeq";
        readonly msg: "batch seq must be the notary's next seq";
    }, {
        readonly code: 6017;
        readonly name: "BadSize";
        readonly msg: "batch size outside 1..=max_leaves";
    }, {
        readonly code: 6018;
        readonly name: "BadAfterRange";
        readonly msg: "after slots must satisfy first <= last <= now";
    }, {
        readonly code: 6019;
        readonly name: "FoldFirst";
        readonly msg: "the ring slot still holds a batch of an epoch not folded yet: fold it first";
    }, {
        readonly code: 6020;
        readonly name: "NotInRing";
        readonly msg: "this batch is not in the notary's ring";
    }, {
        readonly code: 6021;
        readonly name: "CosignClosed";
        readonly msg: "the cosign window of this batch is over";
    }, {
        readonly code: 6022;
        readonly name: "AlreadyCosigned";
        readonly msg: "this witness already cosigned this batch";
    }, {
        readonly code: 6023;
        readonly name: "CosignsFull";
        readonly msg: "this batch has its maximum number of cosigns";
    }, {
        readonly code: 6024;
        readonly name: "WrongSample";
        readonly msg: "the receipt is not the derived sample leaf of this batch";
    }, {
        readonly code: 6025;
        readonly name: "BadProof";
        readonly msg: "the Merkle proof does not lead to the root";
    }, {
        readonly code: 6026;
        readonly name: "BadReceipt";
        readonly msg: "malformed APOSTILLE-1 receipt";
    }, {
        readonly code: 6027;
        readonly name: "ReceiptMismatch";
        readonly msg: "the receipt names another notary or batch";
    }, {
        readonly code: 6028;
        readonly name: "GradeAboveNotary";
        readonly msg: "the receipt claims a grade above the notary's";
    }, {
        readonly code: 6029;
        readonly name: "AfterBeyondBatch";
        readonly msg: "the receipt's after slot is later than its batch";
    }, {
        readonly code: 6030;
        readonly name: "FaultedBatch";
        readonly msg: "the notary is faulted: batches from its fault seq on do not verify";
    }, {
        readonly code: 6031;
        readonly name: "NeedEpoch";
        readonly msg: "the batch left the ring: pass its epoch and an epoch proof";
    }, {
        readonly code: 6032;
        readonly name: "WrongEpoch";
        readonly msg: "wrong epoch account for this batch";
    }, {
        readonly code: 6033;
        readonly name: "EpochNotReady";
        readonly msg: "this epoch is not ready to fold (batches missing or cosign window open)";
    }, {
        readonly code: 6034;
        readonly name: "EpochOrder";
        readonly msg: "epochs fold in order";
    }, {
        readonly code: 6035;
        readonly name: "NoSignature";
        readonly msg: "no Ed25519 instruction where expected";
    }, {
        readonly code: 6036;
        readonly name: "BadSignatureLayout";
        readonly msg: "the Ed25519 instruction is not in the one accepted layout";
    }, {
        readonly code: 6037;
        readonly name: "WrongSigner";
        readonly msg: "signed by another key";
    }, {
        readonly code: 6038;
        readonly name: "WrongMessage";
        readonly msg: "the signed message is not the expected one";
    }, {
        readonly code: 6039;
        readonly name: "NoFault";
        readonly msg: "no fault: the evidence is consistent";
    }, {
        readonly code: 6040;
        readonly name: "AlreadyFaulted";
        readonly msg: "the notary is already faulted";
    }, {
        readonly code: 6041;
        readonly name: "BadDeposit";
        readonly msg: "deposit outside the tab limits";
    }, {
        readonly code: 6042;
        readonly name: "BadCap";
        readonly msg: "daily cap below one call's fee";
    }, {
        readonly code: 6043;
        readonly name: "TabClosing";
        readonly msg: "the tab is closing";
    }, {
        readonly code: 6044;
        readonly name: "TabNotClosable";
        readonly msg: "the tab is not closing or its close delay has not passed";
    }, {
        readonly code: 6045;
        readonly name: "NotTabOwner";
        readonly msg: "not the tab's owner";
    }, {
        readonly code: 6046;
        readonly name: "MeterBackwards";
        readonly msg: "a meter count went backwards";
    }, {
        readonly code: 6047;
        readonly name: "MeterFull";
        readonly msg: "the tab's meter slots are full";
    }, {
        readonly code: 6048;
        readonly name: "ExemptQuota";
        readonly msg: "over the holder-exempt quota for today";
    }, {
        readonly code: 6049;
        readonly name: "NotExempt";
        readonly msg: "exempt calls on a tab that is not exempt";
    }, {
        readonly code: 6050;
        readonly name: "NothingToSettle";
        readonly msg: "nothing to settle";
    }, {
        readonly code: 6051;
        readonly name: "NotHolder";
        readonly msg: "not a holder account of the root mint owned by the tab owner with enough tokens";
    }, {
        readonly code: 6052;
        readonly name: "NoRootMint";
        readonly msg: "the root mint is not set";
    }, {
        readonly code: 6053;
        readonly name: "NotOpsPayer";
        readonly msg: "only the notary's ops payer may draw";
    }, {
        readonly code: 6054;
        readonly name: "NothingToMove";
        readonly msg: "nothing to draw or withdraw";
    }, {
        readonly code: 6055;
        readonly name: "NotWitness";
        readonly msg: "not this witness";
    }, {
        readonly code: 6056;
        readonly name: "StillLive";
        readonly msg: "live accounts remain: close them first";
    }, {
        readonly code: 6057;
        readonly name: "Overflow";
        readonly msg: "arithmetic overflow";
    }, {
        readonly code: 6058;
        readonly name: "NotEligible";
        readonly msg: "this witness may not vouch or cosign (bond, age or leaving)";
    }, {
        readonly code: 6059;
        readonly name: "BadSlotHashes";
        readonly msg: "not the SlotHashes sysvar, or the seed slot is not in it";
    }, {
        readonly code: 6060;
        readonly name: "NoAllowance";
        readonly msg: "not enough unreserved deposit for this reservation, or over the notary's reservation limit";
    }, {
        readonly code: 6061;
        readonly name: "OverDailyCap";
        readonly msg: "the reservation would pass the tab's daily cap";
    }, {
        readonly code: 6062;
        readonly name: "FreeBatchTooSoon";
        readonly msg: "a batch with no witness budget sooner than batch_slots / 2 after the previous one";
    }, {
        readonly code: 6063;
        readonly name: "WrongRecipient";
        readonly msg: "wrong recipient";
    }];
    readonly types: readonly [{
        readonly name: "BatchLog";
        readonly docs: readonly ["The ring of a notary's batches, created by the client (`SystemProgram.createAccount`, owner = this program, space", "`batch_log_space()`) and bound at `propose_notary`. Only the header is typed; entries are read and written by `log.rs`."];
        readonly serialization: "bytemuck";
        readonly repr: {
            readonly kind: "c";
        };
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "ring_len";
                readonly type: "u32";
            }, {
                readonly name: "cring_len";
                readonly type: "u32";
            }, {
                readonly name: "reserved";
                readonly type: {
                    readonly array: readonly ["u8", 24];
                };
            }];
        };
    }, {
        readonly name: "BatchPosted";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "seq";
                readonly type: "u64";
            }, {
                readonly name: "root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "size";
                readonly type: "u32";
            }, {
                readonly name: "first_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "last_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "slot";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Config";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "admin";
                readonly type: "pubkey";
            }, {
                readonly name: "dev";
                readonly docs: readonly ["Where `withdraw_treasury` and the closing sweep send lamports (the dev at init)."];
                readonly type: "pubkey";
            }, {
                readonly name: "root_mint";
                readonly docs: readonly ["$APOSTILLE (zero until `set_root_mint`, which runs once)."];
                readonly type: "pubkey";
            }, {
                readonly name: "root_decimals";
                readonly type: "u8";
            }, {
                readonly name: "domain";
                readonly docs: readonly ["A2-09: the cluster's genesis hash, inside every signed promise, head and settle message."];
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "params";
                readonly type: {
                    readonly defined: {
                        readonly name: "Params";
                    };
                };
            }, {
                readonly name: "counters";
                readonly type: {
                    readonly defined: {
                        readonly name: "Counters";
                    };
                };
            }, {
                readonly name: "live";
                readonly type: {
                    readonly defined: {
                        readonly name: "Live";
                    };
                };
            }, {
                readonly name: "notary_seq";
                readonly docs: readonly ["Next indexes handed out."];
                readonly type: "u16";
            }, {
                readonly name: "witness_seq";
                readonly type: "u32";
            }, {
                readonly name: "paused";
                readonly type: "u8";
            }, {
                readonly name: "closing";
                readonly type: "bool";
            }, {
                readonly name: "genesis_required";
                readonly docs: readonly ["AP-15 launch trust point: a grade A quorum must include a genesis witness while this is true; `end_genesis` turns it off", "for good."];
                readonly type: "bool";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }, {
                readonly name: "pool_bumps";
                readonly docs: readonly ["witness pool, Fidelity Fund, treasury"];
                readonly type: {
                    readonly array: readonly ["u8", 3];
                };
            }];
        };
    }, {
        readonly name: "ConfigInit";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "admin";
                readonly type: "pubkey";
            }, {
                readonly name: "dev";
                readonly type: "pubkey";
            }];
        };
    }, {
        readonly name: "Cosigned";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "seq";
                readonly type: "u64";
            }, {
                readonly name: "witness";
                readonly type: "pubkey";
            }, {
                readonly name: "cosigns";
                readonly type: "u8";
            }, {
                readonly name: "credit";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Counters";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "calls_paid";
                readonly type: "u64";
            }, {
                readonly name: "calls_exempt";
                readonly type: "u64";
            }, {
                readonly name: "tokens_in";
                readonly type: "u64";
            }, {
                readonly name: "tokens_out";
                readonly type: "u64";
            }, {
                readonly name: "fees_settled";
                readonly type: "u64";
            }, {
                readonly name: "batches";
                readonly type: "u64";
            }, {
                readonly name: "leaves";
                readonly type: "u64";
            }, {
                readonly name: "epochs";
                readonly type: "u64";
            }, {
                readonly name: "cosigns";
                readonly type: "u64";
            }, {
                readonly name: "faults";
                readonly type: "u64";
            }, {
                readonly name: "bounties_paid";
                readonly type: "u64";
            }, {
                readonly name: "witness_paid";
                readonly type: "u64";
            }, {
                readonly name: "bonds_forfeited";
                readonly type: "u64";
            }, {
                readonly name: "tabs_open";
                readonly type: "u64";
            }, {
                readonly name: "tabs_total";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Epoch";
        readonly docs: readonly ["`[\"epoch\", notary, n u64]`: the RFC 6962 root over the batch leaves of seqs [n*E, (n+1)*E)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "n";
                readonly type: "u64";
            }, {
                readonly name: "root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "first_seq";
                readonly type: "u64";
            }, {
                readonly name: "count";
                readonly type: "u32";
            }, {
                readonly name: "folded_slot";
                readonly type: "u64";
            }, {
                readonly name: "payer";
                readonly type: "pubkey";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "EpochFolded";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "n";
                readonly type: "u64";
            }, {
                readonly name: "root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "first_seq";
                readonly type: "u64";
            }, {
                readonly name: "count";
                readonly type: "u32";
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
        readonly name: "FaultProven";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "kind";
                readonly type: "u8";
            }, {
                readonly name: "seq";
                readonly type: "u64";
            }, {
                readonly name: "prover";
                readonly type: "pubkey";
            }, {
                readonly name: "recipient";
                readonly type: "pubkey";
            }, {
                readonly name: "forfeited";
                readonly docs: readonly ["the notary's bond and unwithdrawn ops earnings moved into the Fidelity Fund"];
                readonly type: "u64";
            }, {
                readonly name: "bounty";
                readonly docs: readonly ["paid to the recipient from the Fund: min(fault_cap, fund * fault_bps, forfeited)"];
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Head";
        readonly docs: readonly ["A signed head's contents (the rest of the message is fixed by the program, the notary and the seq)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "size";
                readonly type: "u32";
            }, {
                readonly name: "root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "first_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "last_after_slot";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Holder";
        readonly docs: readonly ["`[\"holder\", owner]`: one owner's holder exemption (AP-13: one bag, one quota): the tab it applies to, until when, and today's use."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "owner";
                readonly type: "pubkey";
            }, {
                readonly name: "tab";
                readonly type: "pubkey";
            }, {
                readonly name: "until_slot";
                readonly type: "u64";
            }, {
                readonly name: "day";
                readonly type: "u64";
            }, {
                readonly name: "used_today";
                readonly type: "u32";
            }, {
                readonly name: "payer";
                readonly type: "pubkey";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "Live";
        readonly docs: readonly ["Live accounts per kind: `close_config` needs every one of them closed (so the program owns nothing after it)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notaries";
                readonly type: "u32";
            }, {
                readonly name: "measurements";
                readonly type: "u32";
            }, {
                readonly name: "witnesses";
                readonly type: "u32";
            }, {
                readonly name: "epochs";
                readonly type: "u64";
            }, {
                readonly name: "holders";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Measurement";
        readonly docs: readonly ["`[\"measurement\", digest]`: a reproducible enclave build. `digest` is the §5 measurement digest (platform measurement registers)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "digest";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "platform";
                readonly docs: readonly ["1 TDX, 2 SEV-SNP."];
                readonly type: "u8";
            }, {
                readonly name: "source_commit";
                readonly type: {
                    readonly array: readonly ["u8", 20];
                };
            }, {
                readonly name: "build_hash";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "proposed_slot";
                readonly type: "u64";
            }, {
                readonly name: "active_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "status";
                readonly type: "u8";
            }, {
                readonly name: "payer";
                readonly type: "pubkey";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "MeasurementEvent";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "digest";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "action";
                readonly docs: readonly ["0 proposed, 1 activated, 2 retired, 3 closed"];
                readonly type: "u8";
            }, {
                readonly name: "platform";
                readonly type: "u8";
            }, {
                readonly name: "active_after_slot";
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
        readonly name: "Notary";
        readonly docs: readonly ["`[\"notary\", key]`: one enclave signing key (or the Grade B server key)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "key";
                readonly type: "pubkey";
            }, {
                readonly name: "index";
                readonly type: "u16";
            }, {
                readonly name: "grade";
                readonly type: "u8";
            }, {
                readonly name: "status";
                readonly type: "u8";
            }, {
                readonly name: "measurement";
                readonly docs: readonly ["Zero for Grade B."];
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "quote_hash";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "ops_payer";
                readonly type: "pubkey";
            }, {
                readonly name: "batch_log";
                readonly type: "pubkey";
            }, {
                readonly name: "payer";
                readonly type: "pubkey";
            }, {
                readonly name: "proposed_slot";
                readonly type: "u64";
            }, {
                readonly name: "activate_after_slot";
                readonly type: "u64";
            }, {
                readonly name: "activated_slot";
                readonly type: "u64";
            }, {
                readonly name: "next_seq";
                readonly type: "u64";
            }, {
                readonly name: "epochs_folded";
                readonly type: "u64";
            }, {
                readonly name: "epoch_batches";
                readonly type: "u32";
            }, {
                readonly name: "max_merge_slots";
                readonly type: "u64";
            }, {
                readonly name: "leaves";
                readonly type: "u64";
            }, {
                readonly name: "retired_slot";
                readonly type: "u64";
            }, {
                readonly name: "last_post_slot";
                readonly type: "u64";
            }, {
                readonly name: "last_free_post_slot";
                readonly docs: readonly ["A2-18: the slot of the last batch posted with a zero witness budget"];
                readonly type: "u64";
            }, {
                readonly name: "witness_accrued";
                readonly docs: readonly ["AP-26: witness-pool lamports from this notary's settles not yet assigned to a batch's witness budget."];
                readonly type: "u64";
            }, {
                readonly name: "bond";
                readonly docs: readonly ["AP-14: lamports held in this account above rent = bond + ops_earned. The ops share of every settle fills the bond up to", "`bond_target`, then ops_earned (drawn by the ops payer). A fault moves both into the Fidelity Fund."];
                readonly type: "u64";
            }, {
                readonly name: "ops_earned";
                readonly type: "u64";
            }, {
                readonly name: "fault_kind";
                readonly type: "u8";
            }, {
                readonly name: "fault_seq";
                readonly type: "u64";
            }, {
                readonly name: "fault_slot";
                readonly type: "u64";
            }, {
                readonly name: "vouch_n";
                readonly type: "u8";
            }, {
                readonly name: "vouch_weight";
                readonly type: "u64";
            }, {
                readonly name: "vouch_genesis";
                readonly type: "bool";
            }, {
                readonly name: "vouchers";
                readonly type: {
                    readonly array: readonly ["u32", 32];
                };
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "NotaryEvent";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "index";
                readonly type: "u16";
            }, {
                readonly name: "action";
                readonly docs: readonly ["0 proposed, 1 vouched, 2 activated, 3 retired, 4 closed"];
                readonly type: "u8";
            }, {
                readonly name: "grade";
                readonly type: "u8";
            }, {
                readonly name: "measurement";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "witness";
                readonly type: "pubkey";
            }, {
                readonly name: "slot";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "NotaryMoney";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "action";
                readonly docs: readonly ["0 ops share in (bond part / ops part), 1 ops drawn, 2 bond withdrawn"];
                readonly type: "u8";
            }, {
                readonly name: "bond";
                readonly type: "u64";
            }, {
                readonly name: "ops";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "NotaryStatus";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "version";
                readonly type: "u8";
            }, {
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "index";
                readonly type: "u16";
            }, {
                readonly name: "grade";
                readonly type: "u8";
            }, {
                readonly name: "status";
                readonly docs: readonly ["0 proposed, 1 active, 2 retired, 3 faulted"];
                readonly type: "u8";
            }, {
                readonly name: "faulted";
                readonly type: "bool";
            }, {
                readonly name: "fault_seq";
                readonly docs: readonly ["The seq from which its batches are void; u64::MAX when it is not faulted."];
                readonly type: "u64";
            }, {
                readonly name: "fault_slot";
                readonly type: "u64";
            }, {
                readonly name: "fault_kind";
                readonly docs: readonly ["0 none, 1 omission, 2 late, 3 equivocation"];
                readonly type: "u8";
            }, {
                readonly name: "next_seq";
                readonly type: "u64";
            }, {
                readonly name: "activated_slot";
                readonly type: "u64";
            }, {
                readonly name: "retired_slot";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "OldBatch";
        readonly docs: readonly ["A batch that left the ring, shown through its epoch (FZ-10: the fault proofs take it; `path` = the batch leaf's path in the epoch)."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "size";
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
        readonly name: "Params";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "fee_per_call";
                readonly docs: readonly ["Lamports per paid call (snapshotted into a tab at open; a later rise never reaches an open tab)."];
                readonly type: "u64";
            }, {
                readonly name: "ops_bps";
                readonly type: "u16";
            }, {
                readonly name: "witness_bps";
                readonly type: "u16";
            }, {
                readonly name: "fidelity_bps";
                readonly type: "u16";
            }, {
                readonly name: "treasury_bps";
                readonly type: "u16";
            }, {
                readonly name: "exempt_quota";
                readonly docs: readonly ["Holder-exempt calls per tab per day."];
                readonly type: "u32";
            }, {
                readonly name: "holder_min";
                readonly docs: readonly ["Whole $APOSTILLE a tab owner holds for the exemption (times 10^decimals on chain)."];
                readonly type: "u64";
            }, {
                readonly name: "exempt_slots";
                readonly docs: readonly ["Slots an exemption lasts after `refresh_exempt`."];
                readonly type: "u64";
            }, {
                readonly name: "day_slots";
                readonly docs: readonly ["The \"day\" of daily caps, quotas and ops draws, in slots."];
                readonly type: "u64";
            }, {
                readonly name: "min_tab_deposit";
                readonly type: "u64";
            }, {
                readonly name: "max_tab_deposit";
                readonly type: "u64";
            }, {
                readonly name: "max_settle";
                readonly docs: readonly ["Lamports one settle may move from one tab."];
                readonly type: "u64";
            }, {
                readonly name: "close_delay";
                readonly type: "u64";
            }, {
                readonly name: "batch_slots";
                readonly docs: readonly ["Informational for the gateway: a batch every `batch_slots` or at `max_leaves` (A2-01: not enforced on chain; tiny batches earn", "witnesses nothing extra since the AP-26 budget comes from settled fees)."];
                readonly type: "u64";
            }, {
                readonly name: "max_leaves";
                readonly type: "u32";
            }, {
                readonly name: "max_merge_slots";
                readonly docs: readonly ["Snapshotted into a notary at `propose_notary`."];
                readonly type: "u64";
            }, {
                readonly name: "cosign_delay";
                readonly docs: readonly ["AP-16: cosigns open `cosign_delay` slots after the post; the sample index derives from the hash of that slot (SlotHashes), which", "the notary cannot know when it builds the batch. The window stays inside SlotHashes' 512 slots."];
                readonly type: "u64";
            }, {
                readonly name: "cosign_window";
                readonly type: "u64";
            }, {
                readonly name: "cosign_k";
                readonly docs: readonly ["AP-26: the witness share of the fees a notary settles accrues to that notary; each batch it posts takes everything accrued since", "its previous batch as the batch's witness budget, split equally among its first `cosign_k` cosigners. A batch posted when", "nothing was settled pays witnesses nothing; what a batch's cosigners leave unearned returns to the notary's accrual when its", "cosign entry is reused."];
                readonly type: "u8";
            }, {
                readonly name: "witness_quorum";
                readonly type: "u8";
            }, {
                readonly name: "epoch_batches";
                readonly docs: readonly ["Batches per epoch, snapshotted into a notary at `propose_notary`."];
                readonly type: "u32";
            }, {
                readonly name: "measurement_delay";
                readonly type: "u64";
            }, {
                readonly name: "notary_delay";
                readonly type: "u64";
            }, {
                readonly name: "vouch_quorum";
                readonly type: "u8";
            }, {
                readonly name: "fault_bps";
                readonly type: "u16";
            }, {
                readonly name: "fault_cap";
                readonly type: "u64";
            }, {
                readonly name: "bond_target";
                readonly docs: readonly ["AP-14: a notary's ops share fills its bond up to this first (then its ops earnings). On a fault the bond and the unwithdrawn", "ops earnings go into the Fidelity Fund, and the bounty is min(fault_cap, fund * fault_bps, bond + earnings): no fault ever", "shrinks the fund, and a notary with no bond yields no bounty."];
                readonly type: "u64";
            }, {
                readonly name: "unbond_slots";
                readonly docs: readonly ["Slots after `retire_notary` before its bond can be withdrawn."];
                readonly type: "u64";
            }, {
                readonly name: "retire_settle_slots";
                readonly docs: readonly ["A2-07: a retired notary settles only this many slots after retiring; then its meter slots can be freed (`free_meter`)."];
                readonly type: "u64";
            }, {
                readonly name: "witness_bond";
                readonly docs: readonly ["AP-15: the least bond a witness registers with."];
                readonly type: "u64";
            }, {
                readonly name: "witness_unbond";
                readonly docs: readonly ["Slots between a witness's `request_leave` and its bond coming back."];
                readonly type: "u64";
            }, {
                readonly name: "vouch_min_bond";
                readonly docs: readonly ["A vouch counts only from a witness with at least this bond and (unless genesis) at least this age in slots."];
                readonly type: "u64";
            }, {
                readonly name: "vouch_age";
                readonly type: "u64";
            }, {
                readonly name: "vouch_weight_cap";
                readonly docs: readonly ["A vouch weighs min(bond, vouch_weight_cap); grade A needs `vouch_quorum` vouches weighing `vouch_quorum_bond` in all."];
                readonly type: "u64";
            }, {
                readonly name: "vouch_quorum_bond";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "ParamsSet";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "params";
                readonly type: {
                    readonly defined: {
                        readonly name: "Params";
                    };
                };
            }];
        };
    }, {
        readonly name: "Pool";
        readonly docs: readonly ["`[\"pool\", kind]`: witness pool (1), Fidelity Fund (2), treasury (3). Free lamports = lamports - rent - owed."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "kind";
                readonly type: "u8";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }, {
                readonly name: "owed";
                readonly docs: readonly ["Lamports credited to witnesses and not claimed yet (witness pool only)."];
                readonly type: "u64";
            }, {
                readonly name: "inflow";
                readonly type: "u64";
            }, {
                readonly name: "outflow";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "PoolMoved";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "kind";
                readonly type: "u8";
            }, {
                readonly name: "action";
                readonly docs: readonly ["1 treasury withdrawal, 2 closing sweep"];
                readonly type: "u8";
            }, {
                readonly name: "to";
                readonly type: "pubkey";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Reserved";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "tab";
                readonly type: "pubkey";
            }, {
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "reserved";
                readonly type: "u64";
            }, {
                readonly name: "added";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Settled";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "tab";
                readonly type: "pubkey";
            }, {
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "calls";
                readonly type: "u64";
            }, {
                readonly name: "amount";
                readonly type: "u64";
            }, {
                readonly name: "exempt";
                readonly type: "u64";
            }, {
                readonly name: "exempt_dropped";
                readonly docs: readonly ["A2-02/03: exempt calls not admitted (no fresh holder record on this tab, or over today's quota): dropped, never blocking."];
                readonly type: "u64";
            }, {
                readonly name: "tokens_in";
                readonly type: "u64";
            }, {
                readonly name: "tokens_out";
                readonly type: "u64";
            }, {
                readonly name: "unsettled_calls";
                readonly type: "u64";
            }, {
                readonly name: "meter_root";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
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
    }, {
        readonly name: "TabEvent";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "tab";
                readonly type: "pubkey";
            }, {
                readonly name: "owner";
                readonly type: "pubkey";
            }, {
                readonly name: "id";
                readonly type: "u64";
            }, {
                readonly name: "action";
                readonly docs: readonly ["0 opened, 1 topped up, 2 set, 3 exempt refreshed (lamports = until slot), 4 close requested, 5 closed"];
                readonly type: "u8";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
            }, {
                readonly name: "slot";
                readonly type: "u64";
            }];
        };
    }, {
        readonly name: "Verified";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "seq";
                readonly type: "u64";
            }, {
                readonly name: "leaf";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "via_epoch";
                readonly type: "bool";
            }];
        };
    }, {
        readonly name: "VerifyResult";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "version";
                readonly type: "u8";
            }, {
                readonly name: "leaf";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "grade";
                readonly docs: readonly ["The notary's on-chain grade (0 B, 1 A, 2 A+)."];
                readonly type: "u8";
            }, {
                readonly name: "notary";
                readonly type: "pubkey";
            }, {
                readonly name: "notary_index";
                readonly type: "u16";
            }, {
                readonly name: "notary_status";
                readonly docs: readonly ["1 active, 2 retired, 3 faulted (at the time of this verify)"];
                readonly type: "u8";
            }, {
                readonly name: "notary_faulted";
                readonly type: "bool";
            }, {
                readonly name: "notary_fault_seq";
                readonly docs: readonly ["The seq from which the notary's batches are void; u64::MAX when it is not faulted."];
                readonly type: "u64";
            }, {
                readonly name: "batch_seq";
                readonly type: "u64";
            }, {
                readonly name: "leaf_index";
                readonly type: "u32";
            }, {
                readonly name: "batch_size";
                readonly type: "u32";
            }, {
                readonly name: "after_slot";
                readonly type: "u64";
            }, {
                readonly name: "before_slot";
                readonly docs: readonly ["The slot the batch was posted in."];
                readonly type: "u64";
            }, {
                readonly name: "via_epoch";
                readonly docs: readonly ["true when the proof went through an epoch root (the batch left the ring)."];
                readonly type: "bool";
            }, {
                readonly name: "witnesses";
                readonly type: "u8";
            }, {
                readonly name: "witnessed";
                readonly type: "bool";
            }, {
                readonly name: "witness_budget";
                readonly docs: readonly ["A2-18: the batch's witness budget (lamports; 0 when unknown or nothing was settled before it)."];
                readonly type: "u64";
            }, {
                readonly name: "signers_hash";
                readonly docs: readonly ["h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness pubkey) in cosign order (FZ-04; also inside the batch leaf)."];
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "signers_bond";
                readonly docs: readonly ["The sum of the cosigners' bonds when they cosigned (FZ-08; 0 through an epoch). The quorum's security is the capital of the", "witnesses' bonds: a consumer sets its own policy on it."];
                readonly type: "u64";
            }, {
                readonly name: "signers_known";
                readonly docs: readonly ["The cosigners' witness indexes are known while the cosign ring holds the batch: `signers[..signers_n]`, the rest zero."];
                readonly type: "bool";
            }, {
                readonly name: "signers_n";
                readonly type: "u8";
            }, {
                readonly name: "signers";
                readonly type: {
                    readonly array: readonly ["u32", 16];
                };
            }, {
                readonly name: "provider_id";
                readonly type: "u16";
            }, {
                readonly name: "endpoint_id";
                readonly type: "u16";
            }, {
                readonly name: "model_requested_hash";
                readonly docs: readonly ["sha256 of the model strings' bytes."];
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "model_reported_hash";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "request_commit";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "response_commit";
                readonly type: {
                    readonly array: readonly ["u8", 32];
                };
            }, {
                readonly name: "usage_in";
                readonly type: "u32";
            }, {
                readonly name: "usage_out";
                readonly type: "u32";
            }, {
                readonly name: "tab";
                readonly type: "pubkey";
            }, {
                readonly name: "flags";
                readonly type: "u16";
            }];
        };
    }, {
        readonly name: "Witness";
        readonly docs: readonly ["`[\"witness\", key]`: an independent witness. Rent is its only deposit."];
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "key";
                readonly type: "pubkey";
            }, {
                readonly name: "owner";
                readonly docs: readonly ["Receives `claim_witness` and the account's rent at close."];
                readonly type: "pubkey";
            }, {
                readonly name: "index";
                readonly type: "u32";
            }, {
                readonly name: "earned";
                readonly type: "u64";
            }, {
                readonly name: "claimed";
                readonly type: "u64";
            }, {
                readonly name: "cosigns";
                readonly type: "u64";
            }, {
                readonly name: "vouches";
                readonly type: "u32";
            }, {
                readonly name: "registered_slot";
                readonly type: "u64";
            }, {
                readonly name: "bond";
                readonly docs: readonly ["AP-15: the witness's bond, held in this account above rent (back to the owner `witness_unbond` slots after `request_leave`)."];
                readonly type: "u64";
            }, {
                readonly name: "genesis";
                readonly docs: readonly ["A launch witness named by the admin (counts for the genesis quorum rule, no age needed)."];
                readonly type: "bool";
            }, {
                readonly name: "leave_at";
                readonly docs: readonly ["0 = serving; else the slot from which `close_witness` by its key returns the bond."];
                readonly type: "u64";
            }, {
                readonly name: "bump";
                readonly type: "u8";
            }];
        };
    }, {
        readonly name: "WitnessEvent";
        readonly type: {
            readonly kind: "struct";
            readonly fields: readonly [{
                readonly name: "witness";
                readonly type: "pubkey";
            }, {
                readonly name: "owner";
                readonly type: "pubkey";
            }, {
                readonly name: "index";
                readonly type: "u32";
            }, {
                readonly name: "action";
                readonly docs: readonly ["0 registered, 1 claimed, 2 closed, 3 leave requested, 4 made genesis"];
                readonly type: "u8";
            }, {
                readonly name: "lamports";
                readonly type: "u64";
            }];
        };
    }];
};
