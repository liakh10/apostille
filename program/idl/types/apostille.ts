/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/apostille.json`.
 */
export type Apostille = {
  "address": "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym",
  "metadata": {
    "name": "apostille",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Apostille: an AI-call notary. Batches of sealed-call receipts anchored as Merkle roots, witnessed, provable faults paid from the Fidelity Fund, tabs metered per call, and verify by CPI"
  },
  "instructions": [
    {
      "name": "activateMeasurement",
      "docs": [
        "Permissionless once the notice has passed."
      ],
      "discriminator": [
        130,
        73,
        198,
        225,
        178,
        6,
        145,
        118
      ],
      "accounts": [
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "measurement.digest",
                "account": "measurement"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "activateNotary",
      "docs": [
        "Permissionless: after the notice; for grade A also an active measurement and the quorum (`vouch_quorum` vouches weighing",
        "`vouch_quorum_bond`, one of them a genesis witness while `genesis_required`)."
      ],
      "discriminator": [
        140,
        172,
        102,
        122,
        235,
        172,
        64,
        185
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "measurement",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "claimWitness",
      "docs": [
        "The witness's earnings to its owner."
      ],
      "discriminator": [
        113,
        195,
        245,
        217,
        182,
        2,
        32,
        220
      ],
      "accounts": [
        {
          "name": "key",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "owner",
          "writable": true,
          "relations": [
            "witness"
          ]
        },
        {
          "name": "witnessPool",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeBegin",
      "docs": [
        "No new tab, top-up, witness, notary, measurement or batch from now on; tabs close at once to their owners."
      ],
      "discriminator": [
        161,
        49,
        64,
        17,
        104,
        205,
        191,
        182
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "closeConfig",
      "docs": [
        "While closing, once no tab, witness, notary, epoch or measurement is left: every pool and the config to the dev. The program",
        "then owns nothing."
      ],
      "discriminator": [
        145,
        9,
        72,
        157,
        95,
        125,
        61,
        85
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witnessPool",
          "writable": true
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "dev",
          "writable": true,
          "relations": [
            "config"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeEpoch",
      "docs": [
        "While closing: an epoch, rent to whoever folded it."
      ],
      "discriminator": [
        13,
        87,
        7,
        133,
        109,
        14,
        83,
        25
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "epoch.notary",
                "account": "epoch"
              },
              {
                "kind": "account",
                "path": "epoch.n",
                "account": "epoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeHolder",
      "docs": [
        "The owner drops its exemption record, or the admin while closing: rent to whoever paid it."
      ],
      "discriminator": [
        88,
        22,
        239,
        228,
        245,
        64,
        37,
        78
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "holder",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  104,
                  111,
                  108,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "holder.owner",
                "account": "holder"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "holder"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeMeasurement",
      "docs": [
        "While closing: a measurement, rent to whoever proposed it."
      ],
      "discriminator": [
        14,
        159,
        203,
        134,
        11,
        220,
        52,
        137
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "measurement.digest",
                "account": "measurement"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "measurement"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeNotary",
      "docs": [
        "While closing: a notary and its BatchLog; its bond and ops earnings to its ops payer, the rents to whoever paid them."
      ],
      "discriminator": [
        152,
        70,
        99,
        36,
        147,
        6,
        41,
        4
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "opsPayer",
          "writable": true,
          "relations": [
            "notary"
          ]
        },
        {
          "name": "batchLog",
          "writable": true
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "notary"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeTab",
      "docs": [
        "Permissionless once the close timer ran out, or at once while the program is closing: what the tab holds and its rent go",
        "to the owner."
      ],
      "discriminator": [
        50,
        190,
        117,
        26,
        0,
        101,
        166,
        239
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "owner",
          "writable": true,
          "relations": [
            "tab"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "closeWitness",
      "docs": [
        "A witness leaves (its key signs, `witness_unbond` slots after `request_leave`), or the admin closes it while closing: its",
        "earnings, bond and rent to its owner."
      ],
      "discriminator": [
        154,
        67,
        45,
        34,
        197,
        14,
        71,
        159
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "witness"
              }
            ]
          }
        },
        {
          "name": "owner",
          "writable": true,
          "relations": [
            "witness"
          ]
        },
        {
          "name": "witnessPool",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "cosign",
      "docs": [
        "A witness cosigns batch `seq` within `cosign_window`, showing the receipt at the sample index derived from the root and its key",
        "(proof it fetched the batch data). The first `cosign_k` cosigners each earn budget / cosign_k of the batch's witness budget",
        "(AP-26: fees this notary actually settled since its previous batch)."
      ],
      "discriminator": [
        115,
        68,
        98,
        240,
        148,
        209,
        83,
        54
      ],
      "accounts": [
        {
          "name": "key",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "notary",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog",
          "writable": true
        },
        {
          "name": "witnessPool",
          "writable": true
        },
        {
          "name": "slotHashes"
        }
      ],
      "args": [
        {
          "name": "seq",
          "type": "u64"
        },
        {
          "name": "receipt",
          "type": "bytes"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        }
      ]
    },
    {
      "name": "drawOps",
      "docs": [
        "The notary's ops payer draws its ops earnings (not the bond), unless the notary is faulted."
      ],
      "discriminator": [
        4,
        0,
        58,
        157,
        220,
        125,
        9,
        190
      ],
      "accounts": [
        {
          "name": "opsPayer",
          "writable": true,
          "signer": true,
          "relations": [
            "notary"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "endGenesis",
      "docs": [
        "The genesis rule ends for good."
      ],
      "discriminator": [
        91,
        51,
        59,
        63,
        254,
        69,
        54,
        188
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "foldEpoch",
      "docs": [
        "Permissionless crank: epoch `n` of a notary (batches [n*E, (n+1)*E), all still in the ring, their cosign windows over) folds",
        "into one RFC 6962 root of batch leaves. The caller pays the epoch's rent (back to it at close)."
      ],
      "discriminator": [
        235,
        15,
        95,
        160,
        174,
        220,
        233,
        23
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog"
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              },
              {
                "kind": "arg",
                "path": "n"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "n",
          "type": "u64"
        }
      ]
    },
    {
      "name": "freeMeter",
      "docs": [
        "Permissionless (A2-05): frees a tab's meter slot held by a faulted notary, or by a retired one after `retire_settle_slots`."
      ],
      "discriminator": [
        68,
        201,
        176,
        201,
        142,
        139,
        173,
        109
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "initConfig",
      "docs": [
        "The program's upgrade authority makes the config (launch parameters, CONTRACT §2) and the four pools; it becomes admin and dev.",
        "`domain`: the cluster's genesis hash (A2-09: every signed message carries it, so none counts on another cluster)."
      ],
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witnessPool",
          "writable": true
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "programData"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "domain",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "notaryStatus",
      "docs": [
        "Read-only, free, for other programs (the stable external interface): a notary's status as return data (`NotaryStatus`), so",
        "nobody reads the Notary account's offsets. Check the return data's program id, as with `verify`."
      ],
      "discriminator": [
        195,
        173,
        111,
        188,
        160,
        172,
        251,
        144
      ],
      "accounts": [
        {
          "name": "notary",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        }
      ],
      "args": [],
      "returns": {
        "defined": {
          "name": "notaryStatus"
        }
      }
    },
    {
      "name": "openTab",
      "docs": [
        "A prepaid SOL tab. The fee per call is snapshotted; `session_key_hash` = sha256(session public key) for tab tokens;",
        "`min_grade`: only notaries of this grade or above settle it (AP-11)."
      ],
      "discriminator": [
        76,
        59,
        11,
        59,
        218,
        58,
        30,
        59
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "arg",
                "path": "id"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "id",
          "type": "u64"
        },
        {
          "name": "deposit",
          "type": "u64"
        },
        {
          "name": "sessionKeyHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "dailyCap",
          "type": "u64"
        },
        {
          "name": "minGrade",
          "type": "u8"
        }
      ]
    },
    {
      "name": "postBatch",
      "docs": [
        "Batch `seq` (the notary's next) is posted exactly as the notary's signed head (its Ed25519 instruction right before this",
        "one): the RFC 6962 root of `size` receipt leaves whose after slots span [first_after_slot, last_after_slot]. Any payer submits",
        "it (the enclave key never signs a transaction). The leaves are in the log store before this (witnesses refuse to cosign",
        "otherwise)."
      ],
      "discriminator": [
        172,
        123,
        234,
        102,
        14,
        213,
        76,
        36
      ],
      "accounts": [
        {
          "name": "payer",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog",
          "writable": true
        },
        {
          "name": "instructions"
        }
      ],
      "args": [
        {
          "name": "seq",
          "type": "u64"
        },
        {
          "name": "root",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "size",
          "type": "u32"
        },
        {
          "name": "firstAfterSlot",
          "type": "u64"
        },
        {
          "name": "lastAfterSlot",
          "type": "u64"
        }
      ]
    },
    {
      "name": "proposeMeasurement",
      "docs": [
        "A reproducible enclave build, active after `measurement_delay` (public notice)."
      ],
      "discriminator": [
        163,
        57,
        23,
        122,
        245,
        229,
        203,
        251
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "digest"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "digest",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "platform",
          "type": "u8"
        },
        {
          "name": "sourceCommit",
          "type": {
            "array": [
              "u8",
              20
            ]
          }
        },
        {
          "name": "buildHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "proposeNotary",
      "docs": [
        "A notary key with its grade (B: no measurement; A / A+: a proposed or active measurement), the attestation quote's hash, its",
        "ops payer, and its BatchLog (created by the client just before, owner this program, `batch_log_space()` bytes). Active after",
        "`notary_delay` and, for grade A, `vouch_quorum` witness vouches."
      ],
      "discriminator": [
        4,
        224,
        151,
        172,
        253,
        210,
        137,
        196
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "arg",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "batchLog",
          "writable": true
        },
        {
          "name": "measurement",
          "optional": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "key",
          "type": "pubkey"
        },
        {
          "name": "grade",
          "type": "u8"
        },
        {
          "name": "measurement",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "quoteHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "opsPayer",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "proveEquivocation",
      "docs": [
        "Two heads the notary signed for one seq with different (size, root) (two Ed25519 instructions right before this one: head a,",
        "then head b), or one head (`b` none, its Ed25519 instruction right before) whose (size, root) contradicts the batch on chain."
      ],
      "discriminator": [
        132,
        143,
        67,
        207,
        63,
        146,
        173,
        92
      ],
      "accounts": [
        {
          "name": "prover",
          "signer": true
        },
        {
          "name": "recipient",
          "writable": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog"
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "instructions"
        },
        {
          "name": "epoch",
          "docs": [
            "The batch's epoch when the batch left the ring (FZ-10)."
          ],
          "optional": true
        }
      ],
      "args": [
        {
          "name": "seq",
          "type": "u64"
        },
        {
          "name": "a",
          "type": {
            "defined": {
              "name": "head"
            }
          }
        },
        {
          "name": "b",
          "type": {
            "option": {
              "defined": {
                "name": "head"
              }
            }
          }
        },
        {
          "name": "old",
          "type": {
            "option": {
              "defined": {
                "name": "oldBatch"
              }
            }
          }
        }
      ]
    },
    {
      "name": "proveLate",
      "docs": [
        "The notary promised (`seq`, `index`, `leaf`) at `issue_slot` (Ed25519 signature over the promise message right before this",
        "instruction), and batch `seq` is not on chain `max_merge_slots` after the issue slot, or was posted later than that, or the",
        "issue slot is in the future."
      ],
      "discriminator": [
        23,
        108,
        88,
        2,
        230,
        180,
        67,
        15
      ],
      "accounts": [
        {
          "name": "prover",
          "signer": true
        },
        {
          "name": "recipient",
          "writable": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog"
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "instructions"
        },
        {
          "name": "epoch",
          "docs": [
            "The batch's epoch when the batch left the ring (FZ-10)."
          ],
          "optional": true
        }
      ],
      "args": [
        {
          "name": "seq",
          "type": "u64"
        },
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "leaf",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "issueSlot",
          "type": "u64"
        },
        {
          "name": "old",
          "type": {
            "option": {
              "defined": {
                "name": "oldBatch"
              }
            }
          }
        }
      ]
    },
    {
      "name": "proveOmission",
      "docs": [
        "The notary promised `leaf` at (`seq`, `index`) at `issue_slot` (its Ed25519 signature over the promise message is the",
        "instruction right before this one), but batch `seq` on chain has fewer than index + 1 leaves, or holds `other` != `leaf` at",
        "`index` (with its proof).",
        "A batch that left the ring is shown through its epoch (`old` + the epoch account, FZ-10)."
      ],
      "discriminator": [
        166,
        76,
        153,
        248,
        57,
        173,
        15,
        117
      ],
      "accounts": [
        {
          "name": "prover",
          "signer": true
        },
        {
          "name": "recipient",
          "writable": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "batchLog"
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "instructions"
        },
        {
          "name": "epoch",
          "docs": [
            "The batch's epoch when the batch left the ring (FZ-10)."
          ],
          "optional": true
        }
      ],
      "args": [
        {
          "name": "seq",
          "type": "u64"
        },
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "leaf",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "issueSlot",
          "type": "u64"
        },
        {
          "name": "other",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "old",
          "type": {
            "option": {
              "defined": {
                "name": "oldBatch"
              }
            }
          }
        }
      ]
    },
    {
      "name": "refreshExempt",
      "docs": [
        "The tab owner (signer, A2-02: nobody else re-points it) shows its token account of the root mint holding at least",
        "`holder_min` whole tokens: the owner's one exemption (`[\"holder\", owner]`, AP-13: one bag, one quota) points at this tab until",
        "now + `exempt_slots`. The token account is passed explicitly (no account scans). The owner pays the record's rent the first time."
      ],
      "discriminator": [
        0,
        42,
        73,
        178,
        209,
        139,
        172,
        219
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "holder",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  104,
                  111,
                  108,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "tokenAccount"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "registerWitness",
      "docs": [
        "Anyone registers a witness key with a bond of at least `witness_bond` (held in the witness account); `owner` receives its",
        "earnings and, after `request_leave` and `witness_unbond` slots, its bond."
      ],
      "discriminator": [
        15,
        169,
        176,
        40,
        255,
        146,
        11,
        147
      ],
      "accounts": [
        {
          "name": "key",
          "writable": true,
          "signer": true
        },
        {
          "name": "ownerAccount"
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "owner",
          "type": "pubkey"
        },
        {
          "name": "bond",
          "type": "u64"
        }
      ]
    },
    {
      "name": "requestClose",
      "docs": [
        "The owner starts the close timer: `close_tab` after `close_delay` (a final settle may land in the window)."
      ],
      "discriminator": [
        82,
        168,
        167,
        86,
        14,
        15,
        199,
        180
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "tab"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "requestLeave",
      "docs": [
        "The witness stops serving (no more cosigns or vouches); `close_witness` by its key after `witness_unbond` slots."
      ],
      "discriminator": [
        25,
        112,
        92,
        69,
        219,
        248,
        146,
        134
      ],
      "accounts": [
        {
          "name": "key",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "reserve",
      "docs": [
        "A2-04/A2-16: a notary reserves part of a tab's deposit for the calls it admits (its signed cumulative reservation, the Ed25519",
        "instruction right before this one, submitted by any payer): only from the deposit no other notary holds. A settle never moves",
        "more than the notary's unspent reservation, so each notary admits calls only up to what is reserved for it. A notary's unspent",
        "reservation is at most RESERVE_MAX_CALLS calls' worth (FZ-17); reservations of a day stay within the tab's daily cap (A2-19)."
      ],
      "discriminator": [
        92,
        99,
        244,
        209,
        28,
        65,
        213,
        157
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "instructions"
        }
      ],
      "args": [
        {
          "name": "reserved",
          "type": "u64"
        }
      ]
    },
    {
      "name": "retireMeasurement",
      "discriminator": [
        117,
        174,
        182,
        13,
        212,
        162,
        55,
        246
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "measurement.digest",
                "account": "measurement"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "retireNotary",
      "docs": [
        "No more batches from this notary; its final settles only within `retire_settle_slots` (A2-07); its unassigned witness accrual",
        "goes to the treasury (no batch of it will ever carry a budget). Its posted batches keep verifying, its promises stay provable."
      ],
      "discriminator": [
        108,
        186,
        233,
        216,
        137,
        7,
        67,
        153
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "witnessPool",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "setDev",
      "discriminator": [
        15,
        184,
        173,
        46,
        126,
        164,
        22,
        131
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "dev",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setGenesisWitness",
      "docs": [
        "AP-15 bootstrap: the admin names a launch witness (no age needed to vouch; a grade A quorum must hold one while",
        "`genesis_required`)."
      ],
      "discriminator": [
        67,
        61,
        76,
        217,
        7,
        5,
        203,
        41
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "witness"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "setParams",
      "docs": [
        "New parameters inside the hard caps. A tab keeps its fee from its opening (a cut reaches it, a rise does not); a notary keeps",
        "its epoch length and merge window from its proposal."
      ],
      "discriminator": [
        27,
        234,
        178,
        52,
        147,
        2,
        187,
        141
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "params"
            }
          }
        }
      ]
    },
    {
      "name": "setPaused",
      "docs": [
        "bit 0: no new tab or top-up; bit 1: no new witness. Settles, closes, cosigns, faults and verify never pause."
      ],
      "discriminator": [
        91,
        60,
        125,
        192,
        176,
        225,
        166,
        218
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setRootMint",
      "docs": [
        "$APOSTILLE for the holder exemption; once."
      ],
      "discriminator": [
        44,
        41,
        83,
        247,
        144,
        198,
        174,
        89
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "mint"
        }
      ],
      "args": []
    },
    {
      "name": "setTab",
      "docs": [
        "A new session key (tokens of the old one stop working at the gateway) and daily cap."
      ],
      "discriminator": [
        42,
        38,
        165,
        211,
        71,
        210,
        189,
        101
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "tab"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "sessionKeyHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "dailyCap",
          "type": "u64"
        }
      ]
    },
    {
      "name": "settle",
      "docs": [
        "The notary's signed cumulative meter on a tab (the Ed25519 instruction right before this one, over the settle message bound to",
        "the tab's generation), submitted by any payer: paid calls up to what the deposit, the daily cap and `max_settle` allow (the rest",
        "stays unsettled for a later settle), exempt calls within the owner's daily quota (the owner's `holder` account as remaining",
        "account 0), token counts. Only an active or retired notary of at least the tab's `min_grade`. The amount splits: ops to the",
        "notary (bond first), witnesses, Fidelity Fund, treasury. A replayed message moves nothing."
      ],
      "discriminator": [
        175,
        42,
        185,
        87,
        144,
        131,
        102,
        212
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "tab.owner",
                "account": "tab"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "witnessPool",
          "writable": true
        },
        {
          "name": "fidelity",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "instructions"
        }
      ],
      "args": [
        {
          "name": "paidCalls",
          "type": "u64"
        },
        {
          "name": "exemptCalls",
          "type": "u64"
        },
        {
          "name": "tokensIn",
          "type": "u64"
        },
        {
          "name": "tokensOut",
          "type": "u64"
        },
        {
          "name": "meterRoot",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "topUp",
      "discriminator": [
        236,
        225,
        96,
        9,
        60,
        106,
        77,
        208
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "tab"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "tab",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  97,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "account",
                "path": "tab.id",
                "account": "tab"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "verify",
      "docs": [
        "Read-only, free: the receipt's leaf is in batch `seq` of its notary (one hop while the ring holds the batch, else through the",
        "batch's epoch with `epoch_proof`). Returns `VerifyResult` as return data. Fails on a faulted notary's batches from its fault seq",
        "on, unknown batches, a grade above the notary's, an after slot later than the batch, or a bad proof."
      ],
      "discriminator": [
        133,
        161,
        141,
        48,
        120,
        198,
        88,
        150
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary"
        },
        {
          "name": "batchLog"
        },
        {
          "name": "epoch",
          "optional": true
        }
      ],
      "args": [
        {
          "name": "receipt",
          "type": "bytes"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "epochProof",
          "type": {
            "option": {
              "defined": {
                "name": "epochProof"
              }
            }
          }
        }
      ],
      "returns": {
        "defined": {
          "name": "verifyResult"
        }
      }
    },
    {
      "name": "vouchNotary",
      "docs": [
        "A witness vouches it checked the notary's attestation quote off chain (CONTRACT §5). AP-15: only a witness serving with at",
        "least `vouch_min_bond` and (unless genesis) `vouch_age` slots of age; its vouch weighs min(bond, vouch_weight_cap)."
      ],
      "discriminator": [
        237,
        15,
        69,
        199,
        23,
        234,
        187,
        245
      ],
      "accounts": [
        {
          "name": "key",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "witness",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  119,
                  105,
                  116,
                  110,
                  101,
                  115,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "withdrawBond",
      "docs": [
        "The bond back to the ops payer `unbond_slots` after the notary retired (never once faulted)."
      ],
      "discriminator": [
        222,
        199,
        141,
        31,
        188,
        93,
        155,
        40
      ],
      "accounts": [
        {
          "name": "opsPayer",
          "writable": true,
          "signer": true,
          "relations": [
            "notary"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "notary",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  111,
                  116,
                  97,
                  114,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "notary"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "withdrawTreasury",
      "docs": [
        "The treasury's free lamports to the dev."
      ],
      "discriminator": [
        40,
        63,
        122,
        158,
        144,
        216,
        83,
        96
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "dev",
          "writable": true,
          "relations": [
            "config"
          ]
        }
      ],
      "args": []
    }
  ],
  "accounts": [
    {
      "name": "batchLog",
      "discriminator": [
        26,
        69,
        38,
        134,
        132,
        11,
        186,
        78
      ]
    },
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "epoch",
      "discriminator": [
        93,
        83,
        120,
        89,
        151,
        138,
        152,
        108
      ]
    },
    {
      "name": "holder",
      "discriminator": [
        37,
        121,
        1,
        40,
        55,
        46,
        199,
        157
      ]
    },
    {
      "name": "measurement",
      "discriminator": [
        102,
        58,
        48,
        155,
        68,
        220,
        172,
        169
      ]
    },
    {
      "name": "notary",
      "discriminator": [
        111,
        38,
        1,
        164,
        168,
        121,
        0,
        25
      ]
    },
    {
      "name": "pool",
      "discriminator": [
        241,
        154,
        109,
        4,
        17,
        177,
        109,
        188
      ]
    },
    {
      "name": "tab",
      "discriminator": [
        194,
        242,
        40,
        53,
        214,
        169,
        9,
        172
      ]
    },
    {
      "name": "witness",
      "discriminator": [
        104,
        26,
        157,
        218,
        145,
        21,
        83,
        28
      ]
    }
  ],
  "events": [
    {
      "name": "batchPosted",
      "discriminator": [
        154,
        80,
        3,
        154,
        143,
        131,
        227,
        239
      ]
    },
    {
      "name": "configInit",
      "discriminator": [
        116,
        221,
        165,
        57,
        114,
        22,
        241,
        227
      ]
    },
    {
      "name": "cosigned",
      "discriminator": [
        95,
        224,
        218,
        135,
        231,
        32,
        38,
        116
      ]
    },
    {
      "name": "epochFolded",
      "discriminator": [
        237,
        197,
        21,
        141,
        3,
        71,
        77,
        100
      ]
    },
    {
      "name": "faultProven",
      "discriminator": [
        172,
        112,
        187,
        131,
        69,
        183,
        194,
        48
      ]
    },
    {
      "name": "measurementEvent",
      "discriminator": [
        16,
        115,
        43,
        77,
        37,
        237,
        219,
        92
      ]
    },
    {
      "name": "notaryEvent",
      "discriminator": [
        228,
        21,
        183,
        252,
        127,
        182,
        107,
        124
      ]
    },
    {
      "name": "notaryMoney",
      "discriminator": [
        70,
        150,
        59,
        246,
        94,
        127,
        108,
        107
      ]
    },
    {
      "name": "paramsSet",
      "discriminator": [
        57,
        111,
        33,
        252,
        120,
        76,
        98,
        245
      ]
    },
    {
      "name": "poolMoved",
      "discriminator": [
        246,
        230,
        8,
        27,
        176,
        141,
        94,
        86
      ]
    },
    {
      "name": "reserved",
      "discriminator": [
        113,
        14,
        94,
        126,
        13,
        203,
        14,
        65
      ]
    },
    {
      "name": "settled",
      "discriminator": [
        232,
        210,
        40,
        17,
        142,
        124,
        145,
        238
      ]
    },
    {
      "name": "tabEvent",
      "discriminator": [
        0,
        15,
        182,
        150,
        212,
        170,
        26,
        168
      ]
    },
    {
      "name": "verified",
      "discriminator": [
        102,
        108,
        247,
        112,
        212,
        132,
        41,
        71
      ]
    },
    {
      "name": "witnessEvent",
      "discriminator": [
        99,
        84,
        121,
        35,
        194,
        16,
        16,
        203
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "notUpgradeAuthority",
      "msg": "only the program's upgrade authority may initialise the config"
    },
    {
      "code": 6001,
      "name": "notAdmin",
      "msg": "only the admin may do this"
    },
    {
      "code": 6002,
      "name": "badParams",
      "msg": "a parameter is outside its hard cap"
    },
    {
      "code": 6003,
      "name": "paused",
      "msg": "paused: no new tab, top-up or witness"
    },
    {
      "code": 6004,
      "name": "closing",
      "msg": "the program is closing"
    },
    {
      "code": 6005,
      "name": "notClosing",
      "msg": "only while the program is closing"
    },
    {
      "code": 6006,
      "name": "rootMintSet",
      "msg": "the root mint is already set"
    },
    {
      "code": 6007,
      "name": "badMint",
      "msg": "not an initialized SPL Token or Token-2022 mint"
    },
    {
      "code": 6008,
      "name": "measurementState",
      "msg": "the measurement is not in the state this needs"
    },
    {
      "code": 6009,
      "name": "tooEarly",
      "msg": "the notice delay has not passed"
    },
    {
      "code": 6010,
      "name": "notaryState",
      "msg": "the notary is not in the state this needs"
    },
    {
      "code": 6011,
      "name": "badGrade",
      "msg": "grade A needs an active measurement; grade B carries none"
    },
    {
      "code": 6012,
      "name": "noQuorum",
      "msg": "not enough witness vouches for a grade A notary"
    },
    {
      "code": 6013,
      "name": "alreadyVouched",
      "msg": "this witness already vouched for this notary"
    },
    {
      "code": 6014,
      "name": "vouchesFull",
      "msg": "the vouch list is full"
    },
    {
      "code": 6015,
      "name": "badBatchLog",
      "msg": "the batch log account has the wrong owner, size or binding"
    },
    {
      "code": 6016,
      "name": "badSeq",
      "msg": "batch seq must be the notary's next seq"
    },
    {
      "code": 6017,
      "name": "badSize",
      "msg": "batch size outside 1..=max_leaves"
    },
    {
      "code": 6018,
      "name": "badAfterRange",
      "msg": "after slots must satisfy first <= last <= now"
    },
    {
      "code": 6019,
      "name": "foldFirst",
      "msg": "the ring slot still holds a batch of an epoch not folded yet: fold it first"
    },
    {
      "code": 6020,
      "name": "notInRing",
      "msg": "this batch is not in the notary's ring"
    },
    {
      "code": 6021,
      "name": "cosignClosed",
      "msg": "the cosign window of this batch is over"
    },
    {
      "code": 6022,
      "name": "alreadyCosigned",
      "msg": "this witness already cosigned this batch"
    },
    {
      "code": 6023,
      "name": "cosignsFull",
      "msg": "this batch has its maximum number of cosigns"
    },
    {
      "code": 6024,
      "name": "wrongSample",
      "msg": "the receipt is not the derived sample leaf of this batch"
    },
    {
      "code": 6025,
      "name": "badProof",
      "msg": "the Merkle proof does not lead to the root"
    },
    {
      "code": 6026,
      "name": "badReceipt",
      "msg": "malformed APOSTILLE-1 receipt"
    },
    {
      "code": 6027,
      "name": "receiptMismatch",
      "msg": "the receipt names another notary or batch"
    },
    {
      "code": 6028,
      "name": "gradeAboveNotary",
      "msg": "the receipt claims a grade above the notary's"
    },
    {
      "code": 6029,
      "name": "afterBeyondBatch",
      "msg": "the receipt's after slot is later than its batch"
    },
    {
      "code": 6030,
      "name": "faultedBatch",
      "msg": "the notary is faulted: batches from its fault seq on do not verify"
    },
    {
      "code": 6031,
      "name": "needEpoch",
      "msg": "the batch left the ring: pass its epoch and an epoch proof"
    },
    {
      "code": 6032,
      "name": "wrongEpoch",
      "msg": "wrong epoch account for this batch"
    },
    {
      "code": 6033,
      "name": "epochNotReady",
      "msg": "this epoch is not ready to fold (batches missing or cosign window open)"
    },
    {
      "code": 6034,
      "name": "epochOrder",
      "msg": "epochs fold in order"
    },
    {
      "code": 6035,
      "name": "noSignature",
      "msg": "no Ed25519 instruction where expected"
    },
    {
      "code": 6036,
      "name": "badSignatureLayout",
      "msg": "the Ed25519 instruction is not in the one accepted layout"
    },
    {
      "code": 6037,
      "name": "wrongSigner",
      "msg": "signed by another key"
    },
    {
      "code": 6038,
      "name": "wrongMessage",
      "msg": "the signed message is not the expected one"
    },
    {
      "code": 6039,
      "name": "noFault",
      "msg": "no fault: the evidence is consistent"
    },
    {
      "code": 6040,
      "name": "alreadyFaulted",
      "msg": "the notary is already faulted"
    },
    {
      "code": 6041,
      "name": "badDeposit",
      "msg": "deposit outside the tab limits"
    },
    {
      "code": 6042,
      "name": "badCap",
      "msg": "daily cap below one call's fee"
    },
    {
      "code": 6043,
      "name": "tabClosing",
      "msg": "the tab is closing"
    },
    {
      "code": 6044,
      "name": "tabNotClosable",
      "msg": "the tab is not closing or its close delay has not passed"
    },
    {
      "code": 6045,
      "name": "notTabOwner",
      "msg": "not the tab's owner"
    },
    {
      "code": 6046,
      "name": "meterBackwards",
      "msg": "a meter count went backwards"
    },
    {
      "code": 6047,
      "name": "meterFull",
      "msg": "the tab's meter slots are full"
    },
    {
      "code": 6048,
      "name": "exemptQuota",
      "msg": "over the holder-exempt quota for today"
    },
    {
      "code": 6049,
      "name": "notExempt",
      "msg": "exempt calls on a tab that is not exempt"
    },
    {
      "code": 6050,
      "name": "nothingToSettle",
      "msg": "nothing to settle"
    },
    {
      "code": 6051,
      "name": "notHolder",
      "msg": "not a holder account of the root mint owned by the tab owner with enough tokens"
    },
    {
      "code": 6052,
      "name": "noRootMint",
      "msg": "the root mint is not set"
    },
    {
      "code": 6053,
      "name": "notOpsPayer",
      "msg": "only the notary's ops payer may draw"
    },
    {
      "code": 6054,
      "name": "nothingToMove",
      "msg": "nothing to draw or withdraw"
    },
    {
      "code": 6055,
      "name": "notWitness",
      "msg": "not this witness"
    },
    {
      "code": 6056,
      "name": "stillLive",
      "msg": "live accounts remain: close them first"
    },
    {
      "code": 6057,
      "name": "overflow",
      "msg": "arithmetic overflow"
    },
    {
      "code": 6058,
      "name": "notEligible",
      "msg": "this witness may not vouch or cosign (bond, age or leaving)"
    },
    {
      "code": 6059,
      "name": "badSlotHashes",
      "msg": "not the SlotHashes sysvar, or the seed slot is not in it"
    },
    {
      "code": 6060,
      "name": "noAllowance",
      "msg": "not enough unreserved deposit for this reservation, or over the notary's reservation limit"
    },
    {
      "code": 6061,
      "name": "overDailyCap",
      "msg": "the reservation would pass the tab's daily cap"
    },
    {
      "code": 6062,
      "name": "freeBatchTooSoon",
      "msg": "a batch with no witness budget sooner than batch_slots / 2 after the previous one"
    },
    {
      "code": 6063,
      "name": "wrongRecipient",
      "msg": "wrong recipient"
    }
  ],
  "types": [
    {
      "name": "batchLog",
      "docs": [
        "The ring of a notary's batches, created by the client (`SystemProgram.createAccount`, owner = this program, space",
        "`batch_log_space()`) and bound at `propose_notary`. Only the header is typed; entries are read and written by `log.rs`."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "ringLen",
            "type": "u32"
          },
          {
            "name": "cringLen",
            "type": "u32"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                24
              ]
            }
          }
        ]
      }
    },
    {
      "name": "batchPosted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "seq",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "size",
            "type": "u32"
          },
          {
            "name": "firstAfterSlot",
            "type": "u64"
          },
          {
            "name": "lastAfterSlot",
            "type": "u64"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "dev",
            "docs": [
              "Where `withdraw_treasury` and the closing sweep send lamports (the dev at init)."
            ],
            "type": "pubkey"
          },
          {
            "name": "rootMint",
            "docs": [
              "$APOSTILLE (zero until `set_root_mint`, which runs once)."
            ],
            "type": "pubkey"
          },
          {
            "name": "rootDecimals",
            "type": "u8"
          },
          {
            "name": "domain",
            "docs": [
              "A2-09: the cluster's genesis hash, inside every signed promise, head and settle message."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "params",
            "type": {
              "defined": {
                "name": "params"
              }
            }
          },
          {
            "name": "counters",
            "type": {
              "defined": {
                "name": "counters"
              }
            }
          },
          {
            "name": "live",
            "type": {
              "defined": {
                "name": "live"
              }
            }
          },
          {
            "name": "notarySeq",
            "docs": [
              "Next indexes handed out."
            ],
            "type": "u16"
          },
          {
            "name": "witnessSeq",
            "type": "u32"
          },
          {
            "name": "paused",
            "type": "u8"
          },
          {
            "name": "closing",
            "type": "bool"
          },
          {
            "name": "genesisRequired",
            "docs": [
              "AP-15 launch trust point: a grade A quorum must include a genesis witness while this is true; `end_genesis` turns it off",
              "for good."
            ],
            "type": "bool"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "poolBumps",
            "docs": [
              "witness pool, Fidelity Fund, treasury"
            ],
            "type": {
              "array": [
                "u8",
                3
              ]
            }
          }
        ]
      }
    },
    {
      "name": "configInit",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "dev",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "cosigned",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "seq",
            "type": "u64"
          },
          {
            "name": "witness",
            "type": "pubkey"
          },
          {
            "name": "cosigns",
            "type": "u8"
          },
          {
            "name": "credit",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "counters",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "callsPaid",
            "type": "u64"
          },
          {
            "name": "callsExempt",
            "type": "u64"
          },
          {
            "name": "tokensIn",
            "type": "u64"
          },
          {
            "name": "tokensOut",
            "type": "u64"
          },
          {
            "name": "feesSettled",
            "type": "u64"
          },
          {
            "name": "batches",
            "type": "u64"
          },
          {
            "name": "leaves",
            "type": "u64"
          },
          {
            "name": "epochs",
            "type": "u64"
          },
          {
            "name": "cosigns",
            "type": "u64"
          },
          {
            "name": "faults",
            "type": "u64"
          },
          {
            "name": "bountiesPaid",
            "type": "u64"
          },
          {
            "name": "witnessPaid",
            "type": "u64"
          },
          {
            "name": "bondsForfeited",
            "type": "u64"
          },
          {
            "name": "tabsOpen",
            "type": "u64"
          },
          {
            "name": "tabsTotal",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "epoch",
      "docs": [
        "`[\"epoch\", notary, n u64]`: the RFC 6962 root over the batch leaves of seqs [n*E, (n+1)*E)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "firstSeq",
            "type": "u64"
          },
          {
            "name": "count",
            "type": "u32"
          },
          {
            "name": "foldedSlot",
            "type": "u64"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "epochFolded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "n",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "firstSeq",
            "type": "u64"
          },
          {
            "name": "count",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "epochProof",
      "docs": [
        "An epoch hop for `verify` when the batch has left the ring."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "batchSize",
            "type": "u32"
          },
          {
            "name": "postedSlot",
            "type": "u64"
          },
          {
            "name": "cosigns",
            "type": "u8"
          },
          {
            "name": "signersHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "path",
            "type": {
              "vec": {
                "array": [
                  "u8",
                  32
                ]
              }
            }
          }
        ]
      }
    },
    {
      "name": "faultProven",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "seq",
            "type": "u64"
          },
          {
            "name": "prover",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "forfeited",
            "docs": [
              "the notary's bond and unwithdrawn ops earnings moved into the Fidelity Fund"
            ],
            "type": "u64"
          },
          {
            "name": "bounty",
            "docs": [
              "paid to the recipient from the Fund: min(fault_cap, fund * fault_bps, forfeited)"
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "head",
      "docs": [
        "A signed head's contents (the rest of the message is fixed by the program, the notary and the seq)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "size",
            "type": "u32"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "firstAfterSlot",
            "type": "u64"
          },
          {
            "name": "lastAfterSlot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "holder",
      "docs": [
        "`[\"holder\", owner]`: one owner's holder exemption (AP-13: one bag, one quota): the tab it applies to, until when, and today's use."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "tab",
            "type": "pubkey"
          },
          {
            "name": "untilSlot",
            "type": "u64"
          },
          {
            "name": "day",
            "type": "u64"
          },
          {
            "name": "usedToday",
            "type": "u32"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "live",
      "docs": [
        "Live accounts per kind: `close_config` needs every one of them closed (so the program owns nothing after it)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notaries",
            "type": "u32"
          },
          {
            "name": "measurements",
            "type": "u32"
          },
          {
            "name": "witnesses",
            "type": "u32"
          },
          {
            "name": "epochs",
            "type": "u64"
          },
          {
            "name": "holders",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "measurement",
      "docs": [
        "`[\"measurement\", digest]`: a reproducible enclave build. `digest` is the §5 measurement digest (platform measurement registers)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "digest",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "platform",
            "docs": [
              "1 TDX, 2 SEV-SNP."
            ],
            "type": "u8"
          },
          {
            "name": "sourceCommit",
            "type": {
              "array": [
                "u8",
                20
              ]
            }
          },
          {
            "name": "buildHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "proposedSlot",
            "type": "u64"
          },
          {
            "name": "activeAfterSlot",
            "type": "u64"
          },
          {
            "name": "status",
            "type": "u8"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "measurementEvent",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "digest",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "action",
            "docs": [
              "0 proposed, 1 activated, 2 retired, 3 closed"
            ],
            "type": "u8"
          },
          {
            "name": "platform",
            "type": "u8"
          },
          {
            "name": "activeAfterSlot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "meter",
      "docs": [
        "A notary's cumulative meter on a tab (CONTRACT §8): settles carry cumulative counts, so a replay moves nothing."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "docs": [
              "notary index + 1 (0 = empty slot)"
            ],
            "type": "u32"
          },
          {
            "name": "paid",
            "type": "u64"
          },
          {
            "name": "exempt",
            "type": "u64"
          },
          {
            "name": "tokensIn",
            "type": "u64"
          },
          {
            "name": "tokensOut",
            "type": "u64"
          },
          {
            "name": "reserved",
            "docs": [
              "A2-04/A2-16: lamports of the deposit this notary reserved (cumulative, `reserve`); it settles at most `reserved - charged`"
            ],
            "type": "u64"
          },
          {
            "name": "charged",
            "docs": [
              "lamports this notary settled from the tab"
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "notary",
      "docs": [
        "`[\"notary\", key]`: one enclave signing key (or the Grade B server key)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "key",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u16"
          },
          {
            "name": "grade",
            "type": "u8"
          },
          {
            "name": "status",
            "type": "u8"
          },
          {
            "name": "measurement",
            "docs": [
              "Zero for Grade B."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "quoteHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "opsPayer",
            "type": "pubkey"
          },
          {
            "name": "batchLog",
            "type": "pubkey"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "proposedSlot",
            "type": "u64"
          },
          {
            "name": "activateAfterSlot",
            "type": "u64"
          },
          {
            "name": "activatedSlot",
            "type": "u64"
          },
          {
            "name": "nextSeq",
            "type": "u64"
          },
          {
            "name": "epochsFolded",
            "type": "u64"
          },
          {
            "name": "epochBatches",
            "type": "u32"
          },
          {
            "name": "maxMergeSlots",
            "type": "u64"
          },
          {
            "name": "leaves",
            "type": "u64"
          },
          {
            "name": "retiredSlot",
            "type": "u64"
          },
          {
            "name": "lastPostSlot",
            "type": "u64"
          },
          {
            "name": "lastFreePostSlot",
            "docs": [
              "A2-18: the slot of the last batch posted with a zero witness budget"
            ],
            "type": "u64"
          },
          {
            "name": "witnessAccrued",
            "docs": [
              "AP-26: witness-pool lamports from this notary's settles not yet assigned to a batch's witness budget."
            ],
            "type": "u64"
          },
          {
            "name": "bond",
            "docs": [
              "AP-14: lamports held in this account above rent = bond + ops_earned. The ops share of every settle fills the bond up to",
              "`bond_target`, then ops_earned (drawn by the ops payer). A fault moves both into the Fidelity Fund."
            ],
            "type": "u64"
          },
          {
            "name": "opsEarned",
            "type": "u64"
          },
          {
            "name": "faultKind",
            "type": "u8"
          },
          {
            "name": "faultSeq",
            "type": "u64"
          },
          {
            "name": "faultSlot",
            "type": "u64"
          },
          {
            "name": "vouchN",
            "type": "u8"
          },
          {
            "name": "vouchWeight",
            "type": "u64"
          },
          {
            "name": "vouchGenesis",
            "type": "bool"
          },
          {
            "name": "vouchers",
            "type": {
              "array": [
                "u32",
                32
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "notaryEvent",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u16"
          },
          {
            "name": "action",
            "docs": [
              "0 proposed, 1 vouched, 2 activated, 3 retired, 4 closed"
            ],
            "type": "u8"
          },
          {
            "name": "grade",
            "type": "u8"
          },
          {
            "name": "measurement",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "witness",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "notaryMoney",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "action",
            "docs": [
              "0 ops share in (bond part / ops part), 1 ops drawn, 2 bond withdrawn"
            ],
            "type": "u8"
          },
          {
            "name": "bond",
            "type": "u64"
          },
          {
            "name": "ops",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "notaryStatus",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u16"
          },
          {
            "name": "grade",
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "0 proposed, 1 active, 2 retired, 3 faulted"
            ],
            "type": "u8"
          },
          {
            "name": "faulted",
            "type": "bool"
          },
          {
            "name": "faultSeq",
            "docs": [
              "The seq from which its batches are void; u64::MAX when it is not faulted."
            ],
            "type": "u64"
          },
          {
            "name": "faultSlot",
            "type": "u64"
          },
          {
            "name": "faultKind",
            "docs": [
              "0 none, 1 omission, 2 late, 3 equivocation"
            ],
            "type": "u8"
          },
          {
            "name": "nextSeq",
            "type": "u64"
          },
          {
            "name": "activatedSlot",
            "type": "u64"
          },
          {
            "name": "retiredSlot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "oldBatch",
      "docs": [
        "A batch that left the ring, shown through its epoch (FZ-10: the fault proofs take it; `path` = the batch leaf's path in the epoch)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "size",
            "type": "u32"
          },
          {
            "name": "postedSlot",
            "type": "u64"
          },
          {
            "name": "cosigns",
            "type": "u8"
          },
          {
            "name": "signersHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "path",
            "type": {
              "vec": {
                "array": [
                  "u8",
                  32
                ]
              }
            }
          }
        ]
      }
    },
    {
      "name": "params",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "feePerCall",
            "docs": [
              "Lamports per paid call (snapshotted into a tab at open; a later rise never reaches an open tab)."
            ],
            "type": "u64"
          },
          {
            "name": "opsBps",
            "type": "u16"
          },
          {
            "name": "witnessBps",
            "type": "u16"
          },
          {
            "name": "fidelityBps",
            "type": "u16"
          },
          {
            "name": "treasuryBps",
            "type": "u16"
          },
          {
            "name": "exemptQuota",
            "docs": [
              "Holder-exempt calls per tab per day."
            ],
            "type": "u32"
          },
          {
            "name": "holderMin",
            "docs": [
              "Whole $APOSTILLE a tab owner holds for the exemption (times 10^decimals on chain)."
            ],
            "type": "u64"
          },
          {
            "name": "exemptSlots",
            "docs": [
              "Slots an exemption lasts after `refresh_exempt`."
            ],
            "type": "u64"
          },
          {
            "name": "daySlots",
            "docs": [
              "The \"day\" of daily caps, quotas and ops draws, in slots."
            ],
            "type": "u64"
          },
          {
            "name": "minTabDeposit",
            "type": "u64"
          },
          {
            "name": "maxTabDeposit",
            "type": "u64"
          },
          {
            "name": "maxSettle",
            "docs": [
              "Lamports one settle may move from one tab."
            ],
            "type": "u64"
          },
          {
            "name": "closeDelay",
            "type": "u64"
          },
          {
            "name": "batchSlots",
            "docs": [
              "Informational for the gateway: a batch every `batch_slots` or at `max_leaves` (A2-01: not enforced on chain; tiny batches earn",
              "witnesses nothing extra since the AP-26 budget comes from settled fees)."
            ],
            "type": "u64"
          },
          {
            "name": "maxLeaves",
            "type": "u32"
          },
          {
            "name": "maxMergeSlots",
            "docs": [
              "Snapshotted into a notary at `propose_notary`."
            ],
            "type": "u64"
          },
          {
            "name": "cosignDelay",
            "docs": [
              "AP-16: cosigns open `cosign_delay` slots after the post; the sample index derives from the hash of that slot (SlotHashes), which",
              "the notary cannot know when it builds the batch. The window stays inside SlotHashes' 512 slots."
            ],
            "type": "u64"
          },
          {
            "name": "cosignWindow",
            "type": "u64"
          },
          {
            "name": "cosignK",
            "docs": [
              "AP-26: the witness share of the fees a notary settles accrues to that notary; each batch it posts takes everything accrued since",
              "its previous batch as the batch's witness budget, split equally among its first `cosign_k` cosigners. A batch posted when",
              "nothing was settled pays witnesses nothing; what a batch's cosigners leave unearned returns to the notary's accrual when its",
              "cosign entry is reused."
            ],
            "type": "u8"
          },
          {
            "name": "witnessQuorum",
            "type": "u8"
          },
          {
            "name": "epochBatches",
            "docs": [
              "Batches per epoch, snapshotted into a notary at `propose_notary`."
            ],
            "type": "u32"
          },
          {
            "name": "measurementDelay",
            "type": "u64"
          },
          {
            "name": "notaryDelay",
            "type": "u64"
          },
          {
            "name": "vouchQuorum",
            "type": "u8"
          },
          {
            "name": "faultBps",
            "type": "u16"
          },
          {
            "name": "faultCap",
            "type": "u64"
          },
          {
            "name": "bondTarget",
            "docs": [
              "AP-14: a notary's ops share fills its bond up to this first (then its ops earnings). On a fault the bond and the unwithdrawn",
              "ops earnings go into the Fidelity Fund, and the bounty is min(fault_cap, fund * fault_bps, bond + earnings): no fault ever",
              "shrinks the fund, and a notary with no bond yields no bounty."
            ],
            "type": "u64"
          },
          {
            "name": "unbondSlots",
            "docs": [
              "Slots after `retire_notary` before its bond can be withdrawn."
            ],
            "type": "u64"
          },
          {
            "name": "retireSettleSlots",
            "docs": [
              "A2-07: a retired notary settles only this many slots after retiring; then its meter slots can be freed (`free_meter`)."
            ],
            "type": "u64"
          },
          {
            "name": "witnessBond",
            "docs": [
              "AP-15: the least bond a witness registers with."
            ],
            "type": "u64"
          },
          {
            "name": "witnessUnbond",
            "docs": [
              "Slots between a witness's `request_leave` and its bond coming back."
            ],
            "type": "u64"
          },
          {
            "name": "vouchMinBond",
            "docs": [
              "A vouch counts only from a witness with at least this bond and (unless genesis) at least this age in slots."
            ],
            "type": "u64"
          },
          {
            "name": "vouchAge",
            "type": "u64"
          },
          {
            "name": "vouchWeightCap",
            "docs": [
              "A vouch weighs min(bond, vouch_weight_cap); grade A needs `vouch_quorum` vouches weighing `vouch_quorum_bond` in all."
            ],
            "type": "u64"
          },
          {
            "name": "vouchQuorumBond",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "paramsSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "params",
            "type": {
              "defined": {
                "name": "params"
              }
            }
          }
        ]
      }
    },
    {
      "name": "pool",
      "docs": [
        "`[\"pool\", kind]`: witness pool (1), Fidelity Fund (2), treasury (3). Free lamports = lamports - rent - owed."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "owed",
            "docs": [
              "Lamports credited to witnesses and not claimed yet (witness pool only)."
            ],
            "type": "u64"
          },
          {
            "name": "inflow",
            "type": "u64"
          },
          {
            "name": "outflow",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "poolMoved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "action",
            "docs": [
              "1 treasury withdrawal, 2 closing sweep"
            ],
            "type": "u8"
          },
          {
            "name": "to",
            "type": "pubkey"
          },
          {
            "name": "lamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "reserved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tab",
            "type": "pubkey"
          },
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "reserved",
            "type": "u64"
          },
          {
            "name": "added",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "settled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tab",
            "type": "pubkey"
          },
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "calls",
            "type": "u64"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "exempt",
            "type": "u64"
          },
          {
            "name": "exemptDropped",
            "docs": [
              "A2-02/03: exempt calls not admitted (no fresh holder record on this tab, or over today's quota): dropped, never blocking."
            ],
            "type": "u64"
          },
          {
            "name": "tokensIn",
            "type": "u64"
          },
          {
            "name": "tokensOut",
            "type": "u64"
          },
          {
            "name": "unsettledCalls",
            "type": "u64"
          },
          {
            "name": "meterRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "tab",
      "docs": [
        "`[\"tab\", owner, id u64]`: a prepaid tab in SOL. Lamports = rent + deposit - settled, always."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "mint",
            "docs": [
              "Zero = SOL (USDC vaults are phase 1.5)."
            ],
            "type": "pubkey"
          },
          {
            "name": "deposit",
            "type": "u64"
          },
          {
            "name": "settled",
            "type": "u64"
          },
          {
            "name": "fee",
            "docs": [
              "Lamports per call, snapshotted at open (a settle charges min(this, the config's))."
            ],
            "type": "u64"
          },
          {
            "name": "sessionKeyHash",
            "docs": [
              "sha256(session public key): the gateway checks tab tokens against it."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "dailyCap",
            "docs": [
              "A2-19: lamports notaries may RESERVE per day (taken at `reserve`; a settle inside a reservation ignores a cap lowered later)."
            ],
            "type": "u64"
          },
          {
            "name": "day",
            "type": "u64"
          },
          {
            "name": "spentToday",
            "docs": [
              "lamports reserved today"
            ],
            "type": "u64"
          },
          {
            "name": "minGrade",
            "docs": [
              "AP-11: only notaries of at least this grade settle this tab (chosen at open; 1 = A by default in clients once A exists)."
            ],
            "type": "u8"
          },
          {
            "name": "closeAt",
            "docs": [
              "0 = open; else the slot from which `close_tab` runs."
            ],
            "type": "u64"
          },
          {
            "name": "openedSlot",
            "type": "u64"
          },
          {
            "name": "meters",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "meter"
                  }
                },
                4
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "tabEvent",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tab",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "action",
            "docs": [
              "0 opened, 1 topped up, 2 set, 3 exempt refreshed (lamports = until slot), 4 close requested, 5 closed"
            ],
            "type": "u8"
          },
          {
            "name": "lamports",
            "type": "u64"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "verified",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "seq",
            "type": "u64"
          },
          {
            "name": "leaf",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "viaEpoch",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "verifyResult",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "leaf",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "grade",
            "docs": [
              "The notary's on-chain grade (0 B, 1 A, 2 A+)."
            ],
            "type": "u8"
          },
          {
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "notaryIndex",
            "type": "u16"
          },
          {
            "name": "notaryStatus",
            "docs": [
              "1 active, 2 retired, 3 faulted (at the time of this verify)"
            ],
            "type": "u8"
          },
          {
            "name": "notaryFaulted",
            "type": "bool"
          },
          {
            "name": "notaryFaultSeq",
            "docs": [
              "The seq from which the notary's batches are void; u64::MAX when it is not faulted."
            ],
            "type": "u64"
          },
          {
            "name": "batchSeq",
            "type": "u64"
          },
          {
            "name": "leafIndex",
            "type": "u32"
          },
          {
            "name": "batchSize",
            "type": "u32"
          },
          {
            "name": "afterSlot",
            "type": "u64"
          },
          {
            "name": "beforeSlot",
            "docs": [
              "The slot the batch was posted in."
            ],
            "type": "u64"
          },
          {
            "name": "viaEpoch",
            "docs": [
              "true when the proof went through an epoch root (the batch left the ring)."
            ],
            "type": "bool"
          },
          {
            "name": "witnesses",
            "type": "u8"
          },
          {
            "name": "witnessed",
            "type": "bool"
          },
          {
            "name": "witnessBudget",
            "docs": [
              "A2-18: the batch's witness budget (lamports; 0 when unknown or nothing was settled before it)."
            ],
            "type": "u64"
          },
          {
            "name": "signersHash",
            "docs": [
              "h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness pubkey) in cosign order (FZ-04; also inside the batch leaf)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "signersBond",
            "docs": [
              "The sum of the cosigners' bonds when they cosigned (FZ-08; 0 through an epoch). The quorum's security is the capital of the",
              "witnesses' bonds: a consumer sets its own policy on it."
            ],
            "type": "u64"
          },
          {
            "name": "signersKnown",
            "docs": [
              "The cosigners' witness indexes are known while the cosign ring holds the batch: `signers[..signers_n]`, the rest zero."
            ],
            "type": "bool"
          },
          {
            "name": "signersN",
            "type": "u8"
          },
          {
            "name": "signers",
            "type": {
              "array": [
                "u32",
                16
              ]
            }
          },
          {
            "name": "providerId",
            "type": "u16"
          },
          {
            "name": "endpointId",
            "type": "u16"
          },
          {
            "name": "modelRequestedHash",
            "docs": [
              "sha256 of the model strings' bytes."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "modelReportedHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "requestCommit",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "responseCommit",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "usageIn",
            "type": "u32"
          },
          {
            "name": "usageOut",
            "type": "u32"
          },
          {
            "name": "tab",
            "type": "pubkey"
          },
          {
            "name": "flags",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "witness",
      "docs": [
        "`[\"witness\", key]`: an independent witness. Rent is its only deposit."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "key",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "docs": [
              "Receives `claim_witness` and the account's rent at close."
            ],
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "earned",
            "type": "u64"
          },
          {
            "name": "claimed",
            "type": "u64"
          },
          {
            "name": "cosigns",
            "type": "u64"
          },
          {
            "name": "vouches",
            "type": "u32"
          },
          {
            "name": "registeredSlot",
            "type": "u64"
          },
          {
            "name": "bond",
            "docs": [
              "AP-15: the witness's bond, held in this account above rent (back to the owner `witness_unbond` slots after `request_leave`)."
            ],
            "type": "u64"
          },
          {
            "name": "genesis",
            "docs": [
              "A launch witness named by the admin (counts for the genesis quorum rule, no age needed)."
            ],
            "type": "bool"
          },
          {
            "name": "leaveAt",
            "docs": [
              "0 = serving; else the slot from which `close_witness` by its key returns the bond."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "witnessEvent",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "witness",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "action",
            "docs": [
              "0 registered, 1 claimed, 2 closed, 3 leave requested, 4 made genesis"
            ],
            "type": "u8"
          },
          {
            "name": "lamports",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
