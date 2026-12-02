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
        "Pays the escrow to `claimer` when the sealed answer meets the policy; the bounty account's rent goes back to its creator."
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
          "writable": true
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
        }
      ]
    },
    {
      "name": "openBounty",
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
            "option": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "lamports",
          "type": "u64"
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
      "name": "used",
      "msg": "the receipt was already used"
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
              "option": {
                "array": [
                  "u8",
                  32
                ]
              }
            }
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
    }
  ]
};
