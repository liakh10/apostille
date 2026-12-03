/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/consumer.json`.
 */
export type Consumer = {
  "address": "HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz",
  "metadata": {
    "name": "consumer",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Example Apostille consumer: pays a bounty only when a sealed answer verifies by CPI"
  },
  "instructions": [
    {
      "name": "cancel",
      "docs": [
        "A2-21: nobody showed a receipt by the deadline (a policy nobody can meet): the escrow and the rent back to the creator."
      ],
      "discriminator": [
        232,
        219,
        223,
        41,
        219,
        236,
        220,
        190
      ],
      "accounts": [
        {
          "name": "bounty",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  117,
                  110,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "creator"
              },
              {
                "kind": "account",
                "path": "bounty.id",
                "account": "bounty"
              }
            ]
          }
        },
        {
          "name": "creator",
          "writable": true,
          "relations": [
            "bounty"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "check",
      "docs": [
        "The same CPI without money: logs what Apostille returned."
      ],
      "discriminator": [
        238,
        251,
        184,
        43,
        83,
        233,
        244,
        65
      ],
      "accounts": [
        {
          "name": "apostille",
          "address": "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym"
        },
        {
          "name": "config"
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
      ]
    },
    {
      "name": "contest",
      "docs": [
        "Anyone shows an earlier receipt of the same question (receipt and proof, no plaintext): it becomes the deciding receipt, unopened,",
        "so it never pays."
      ],
      "discriminator": [
        218,
        11,
        35,
        94,
        201,
        156,
        120,
        251
      ],
      "accounts": [
        {
          "name": "bounty",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  117,
                  110,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "bounty.creator",
                "account": "bounty"
              },
              {
                "kind": "account",
                "path": "bounty.id",
                "account": "bounty"
              }
            ]
          }
        },
        {
          "name": "apostille",
          "address": "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym"
        },
        {
          "name": "config"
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
      ]
    },
    {
      "name": "finish",
      "docs": [
        "After the window: the escrow to the claimer if the earliest receipt is an opened yes, else back to the creator. The bounty's",
        "rent goes back to the creator."
      ],
      "discriminator": [
        67,
        74,
        170,
        132,
        125,
        233,
        182,
        37
      ],
      "accounts": [
        {
          "name": "bounty",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  117,
                  110,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "creator"
              },
              {
                "kind": "account",
                "path": "bounty.id",
                "account": "bounty"
              }
            ]
          }
        },
        {
          "name": "creator",
          "writable": true,
          "relations": [
            "bounty"
          ]
        },
        {
          "name": "payee",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "openBounty",
      "docs": [
        "`verdict`: the exact first text field of a paying answer (1..=32 bytes, e.g. `YES`). `window_slots`: the challenge window, counted",
        "from the first receipt shown (set it above the notary's merge window so earlier calls are on chain in time).",
        "`deadline_slots`: if no receipt was shown this long after the opening, the creator may `cancel`."
      ],
      "discriminator": [
        70,
        22,
        252,
        7,
        127,
        88,
        222,
        198
      ],
      "accounts": [
        {
          "name": "creator",
          "writable": true,
          "signer": true
        },
        {
          "name": "bounty",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  117,
                  110,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "creator"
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
          "name": "modelHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "minGrade",
          "type": "u8"
        },
        {
          "name": "minWitnesses",
          "type": "u8"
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
          "name": "verdict",
          "type": "bytes"
        },
        {
          "name": "requireTemperatureZero",
          "type": "bool"
        },
        {
          "name": "windowSlots",
          "type": "u64"
        },
        {
          "name": "deadlineSlots",
          "type": "u64"
        },
        {
          "name": "lamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "stageOpen",
      "docs": [
        "A staging account for the canonical request and response of the call (request first; its rent comes back at submit)."
      ],
      "discriminator": [
        41,
        9,
        126,
        139,
        3,
        148,
        177,
        177
      ],
      "accounts": [
        {
          "name": "claimer",
          "writable": true,
          "signer": true
        },
        {
          "name": "bounty"
        },
        {
          "name": "stage",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  103,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "claimer"
              },
              {
                "kind": "account",
                "path": "bounty"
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
          "name": "len",
          "type": "u32"
        },
        {
          "name": "requestLen",
          "type": "u32"
        }
      ]
    },
    {
      "name": "stageWrite",
      "discriminator": [
        223,
        105,
        21,
        216,
        20,
        119,
        242,
        211
      ],
      "accounts": [
        {
          "name": "claimer",
          "signer": true
        },
        {
          "name": "stage",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "offset",
          "type": "u32"
        },
        {
          "name": "bytes",
          "type": "bytes"
        }
      ]
    },
    {
      "name": "submit",
      "docs": [
        "The claimer (signer, its own tab paid the call) opens a receipt of the bounty's question: staged request and response with the",
        "revealed salt. It becomes the deciding receipt if it is the earliest shown so far; its verdict is read now."
      ],
      "discriminator": [
        88,
        166,
        102,
        181,
        162,
        127,
        170,
        48
      ],
      "accounts": [
        {
          "name": "claimer",
          "writable": true,
          "signer": true
        },
        {
          "name": "tab",
          "docs": [
            "The Apostille tab the sealed call was paid from (its owner must be the claimer)."
          ]
        },
        {
          "name": "bounty",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  117,
                  110,
                  116,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "bounty.creator",
                "account": "bounty"
              },
              {
                "kind": "account",
                "path": "bounty.id",
                "account": "bounty"
              }
            ]
          }
        },
        {
          "name": "stage",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  103,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "claimer"
              },
              {
                "kind": "account",
                "path": "bounty"
              }
            ]
          }
        },
        {
          "name": "apostille",
          "address": "3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym"
        },
        {
          "name": "config"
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
        },
        {
          "name": "salt",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "bounty",
      "discriminator": [
        237,
        16,
        105,
        198,
        19,
        69,
        242,
        234
      ]
    },
    {
      "name": "stage",
      "discriminator": [
        128,
        95,
        240,
        157,
        209,
        159,
        69,
        179
      ]
    }
  ],
  "events": [
    {
      "name": "checked",
      "discriminator": [
        104,
        222,
        171,
        109,
        20,
        227,
        82,
        102
      ]
    },
    {
      "name": "finished",
      "discriminator": [
        234,
        21,
        140,
        41,
        107,
        28,
        68,
        157
      ]
    },
    {
      "name": "shown",
      "discriminator": [
        79,
        213,
        44,
        56,
        169,
        167,
        22,
        7
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "noReturn",
      "msg": "no return data from the Apostille program"
    },
    {
      "code": 6001,
      "name": "policy",
      "msg": "the receipt does not meet this bounty's policy"
    },
    {
      "code": 6002,
      "name": "notClaimersTab",
      "msg": "the sealed call was not paid from the claimer's own tab"
    },
    {
      "code": 6003,
      "name": "wrongResponse",
      "msg": "the staged response does not match the receipt's response commit"
    },
    {
      "code": 6004,
      "name": "noVerdict",
      "msg": "the response does not carry the expected verdict"
    },
    {
      "code": 6005,
      "name": "badStage",
      "msg": "stage size or write out of range"
    },
    {
      "code": 6006,
      "name": "windowOver",
      "msg": "the challenge window is over"
    },
    {
      "code": 6007,
      "name": "windowOpen",
      "msg": "the challenge window is still open"
    },
    {
      "code": 6008,
      "name": "notEarlier",
      "msg": "not earlier than the receipt already shown"
    },
    {
      "code": 6009,
      "name": "beforeBounty",
      "msg": "the receipt is older than the bounty"
    },
    {
      "code": 6010,
      "name": "notCancellable",
      "msg": "a receipt was shown, or the deadline has not passed"
    }
  ],
  "types": [
    {
      "name": "bounty",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "modelHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "minGrade",
            "type": "u8"
          },
          {
            "name": "minWitnesses",
            "type": "u8"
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
            "name": "verdict",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "verdictLen",
            "type": "u8"
          },
          {
            "name": "requireTemperatureZero",
            "type": "bool"
          },
          {
            "name": "windowSlots",
            "type": "u64"
          },
          {
            "name": "deadlineSlots",
            "type": "u64"
          },
          {
            "name": "openedSlot",
            "type": "u64"
          },
          {
            "name": "lamports",
            "type": "u64"
          },
          {
            "name": "shown",
            "docs": [
              "the deciding (earliest) receipt shown so far"
            ],
            "type": "bool"
          },
          {
            "name": "firstShownSlot",
            "type": "u64"
          },
          {
            "name": "bestAfterSlot",
            "type": "u64"
          },
          {
            "name": "bestLeaf",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "bestNotary",
            "type": "pubkey"
          },
          {
            "name": "bestYes",
            "type": "bool"
          },
          {
            "name": "bestClaimer",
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
      "name": "checked",
      "type": {
        "kind": "struct",
        "fields": [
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
            "name": "notary",
            "type": "pubkey"
          },
          {
            "name": "batchSeq",
            "type": "u64"
          },
          {
            "name": "grade",
            "type": "u8"
          },
          {
            "name": "witnesses",
            "type": "u8"
          },
          {
            "name": "signersBond",
            "type": "u64"
          },
          {
            "name": "viaEpoch",
            "type": "bool"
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
      "name": "finished",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bounty",
            "type": "pubkey"
          },
          {
            "name": "paidTo",
            "type": "pubkey"
          },
          {
            "name": "yes",
            "type": "bool"
          },
          {
            "name": "lamports",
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
      "name": "shown",
      "type": {
        "kind": "struct",
        "fields": [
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
            "name": "afterSlot",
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
            "name": "opened",
            "type": "bool"
          },
          {
            "name": "yes",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "stage",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "requestLen",
            "type": "u32"
          },
          {
            "name": "data",
            "type": "bytes"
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
    }
  ]
};
