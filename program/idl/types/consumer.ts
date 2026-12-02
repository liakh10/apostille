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
      "name": "claim",
      "docs": [
        "Pays the escrow to `claimer` when the sealed answer meets the policy and its staged response (with the revealed `salt`)",
        "carries the verdict; the bounty's rent goes back to its creator, the stage's to the claimer."
      ],
      "discriminator": [
        62,
        198,
        214,
        193,
        213,
        159,
        108,
        210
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
          "name": "creator",
          "writable": true,
          "relations": [
            "bounty"
          ]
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
    },
    {
      "name": "openBounty",
      "docs": [
        "`verdict`: the bytes the answer must contain (1..=32, e.g. `VERDICT: YES`), matched in the canonical response."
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
          "name": "lamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "stageOpen",
      "docs": [
        "A staging account for the canonical request and response of the call (request first; its rent comes back at claim)."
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
            "name": "lamports",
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
            "type": "u64"
          },
          {
            "name": "day",
            "type": "u64"
          },
          {
            "name": "spentToday",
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
