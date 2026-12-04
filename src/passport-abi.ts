// ABI of hook/src/PoolPassport.sol, the parts the agent reads.
// Generated from the Foundry build (hook/out/PoolPassport.sol/PoolPassport.json); keep in sync.

export const poolPassportAbi = [
  {
    "type": "function",
    "name": "WINDOW_HOURS",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "health",
    "inputs": [
      {
        "name": "liquidity",
        "type": "uint128",
        "internalType": "uint128"
      },
      {
        "name": "removedLastHour",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "removedLastDay",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "ageSeconds",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "tradesLastDay",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "outputs": [
      {
        "name": "level",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "why",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "pure"
  },
  {
    "type": "function",
    "name": "hourly",
    "inputs": [
      {
        "name": "id",
        "type": "bytes32",
        "internalType": "PoolId"
      },
      {
        "name": "hoursBack",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "outputs": [
      {
        "name": "series",
        "type": "tuple[]",
        "internalType": "struct PoolPassport.Hour[]",
        "components": [
          {
            "name": "hour",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "swaps",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "maxMoveBps",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "liquidityChanges",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "liquidityAdded",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "liquidityRemoved",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "paidIn0",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "paidIn1",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "paidOut0",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "paidOut1",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "fees0",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "fees1",
            "type": "uint128",
            "internalType": "uint128"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "keyOf",
    "inputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "PoolId"
      }
    ],
    "outputs": [
      {
        "name": "currency0",
        "type": "address",
        "internalType": "Currency"
      },
      {
        "name": "currency1",
        "type": "address",
        "internalType": "Currency"
      },
      {
        "name": "fee",
        "type": "uint24",
        "internalType": "uint24"
      },
      {
        "name": "tickSpacing",
        "type": "int24",
        "internalType": "int24"
      },
      {
        "name": "hooks",
        "type": "address",
        "internalType": "contract IHooks"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "pools",
    "inputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "PoolId"
      }
    ],
    "outputs": [
      {
        "name": "trackedSince",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "lastSwapAt",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "totalSwaps",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "lastSqrtPriceX96",
        "type": "uint160",
        "internalType": "uint160"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "snapshot",
    "inputs": [
      {
        "name": "id",
        "type": "bytes32",
        "internalType": "PoolId"
      },
      {
        "name": "hoursBack",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "outputs": [
      {
        "name": "s",
        "type": "tuple",
        "internalType": "struct PoolPassport.Snapshot",
        "components": [
          {
            "name": "sqrtPriceX96",
            "type": "uint160",
            "internalType": "uint160"
          },
          {
            "name": "tick",
            "type": "int24",
            "internalType": "int24"
          },
          {
            "name": "liquidity",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "lpFee",
            "type": "uint24",
            "internalType": "uint24"
          },
          {
            "name": "trackedSince",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "lastSwapAt",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "totalSwaps",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "hoursBack",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "swaps",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "maxMoveBps",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "liquidityChanges",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "liquidityAdded",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "liquidityRemoved",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "paidIn0",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "paidIn1",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "paidOut0",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "paidOut1",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "fees0",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "fees1",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "blockNumber",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "timestamp",
            "type": "uint256",
            "internalType": "uint256"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "status",
    "inputs": [
      {
        "name": "id",
        "type": "bytes32",
        "internalType": "PoolId"
      }
    ],
    "outputs": [
      {
        "name": "level",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "why",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "event",
    "name": "PoolTracked",
    "inputs": [
      {
        "name": "id",
        "type": "bytes32",
        "indexed": true,
        "internalType": "PoolId"
      },
      {
        "name": "currency0",
        "type": "address",
        "indexed": false,
        "internalType": "address"
      },
      {
        "name": "currency1",
        "type": "address",
        "indexed": false,
        "internalType": "address"
      },
      {
        "name": "fee",
        "type": "uint24",
        "indexed": false,
        "internalType": "uint24"
      },
      {
        "name": "tickSpacing",
        "type": "int24",
        "indexed": false,
        "internalType": "int24"
      }
    ],
    "anonymous": false
  }
] as const;
