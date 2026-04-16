# Compound v3 — USDT Market Simulation (viem + Anvil)

Simulate **deposit (supply)** and **withdraw** on the Compound v3 USDT market on Ethereum Mainnet using a local Anvil fork.

## Contract Addresses (Mainnet)

| Contract | Address |
|---|---|
| cUSDTv3 Comet Proxy | `0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840` |
| USDT | `0xdAC17F958D2ee523a2206206994597C13D831ec7` |

## Prerequisites

- **Node.js ≥ 18**
- **Anvil** (part of Foundry) — `curl -L https://foundry.paradigm.xyz | bash && foundryup`
- An Ethereum RPC URL (Infura, Alchemy, etc.)

## Setup

```bash
npm install
```

## Step 1 — Start Anvil Fork

```bash
anvil \
  --fork-url https://mainnet.infura.io/v3/YOUR_KEY \
  --fork-block-number 21000000 \
  --chain-id 1
```

Anvil will log its RPC endpoint: `http://127.0.0.1:8545`

## Step 2 — Run the Simulation

```bash
node compound_usdt.js
```

## What the Script Does

```
Step 0  Fund test wallet via whale impersonation (Anvil-only trick)
Step 1  Deposit (supply) 1000 USDT into Compound v3
        ├─ Reset USDT allowance to 0 (USDT quirk — mandatory)
        ├─ Approve Comet to spend USDT
        ├─ simulateContract(supply) ← dry-run, no gas spent
        └─ writeContract(supply)   ← actual tx on the fork
Step 2  Withdraw 500 USDT from Compound v3
        ├─ simulateContract(withdraw) ← dry-run
        └─ writeContract(withdraw)    ← actual tx on the fork
```

## Key Concepts

### USDT Approve Quirk
USDT's `approve()` reverts if the current allowance is non-zero.  
You **must** reset to `0` before setting a new value:

```js
await walletClient.writeContract({ ..., functionName: 'approve', args: [COMET, 0n] });
await walletClient.writeContract({ ..., functionName: 'approve', args: [COMET, amount] });
```

### Simulate Before Write
Always call `publicClient.simulateContract(...)` before `walletClient.writeContract(...)`.  
It catches reverts without spending gas.

```js
const { request } = await publicClient.simulateContract({ ... });
const hash = await walletClient.writeContract(request);
```

### Supply vs Withdraw (Compound v3)

| Action | Function | Effect |
|---|---|---|
| Deposit | `supply(asset, amount)` | USDT → Compound, cUSDTv3 balance increases |
| Withdraw | `withdraw(asset, amount)` | USDT ← Compound, cUSDTv3 balance decreases |

USDT is the **base asset** of this Comet instance.  
Deposited USDT earns the supply APR passively (no cToken exchange rate math needed — `balanceOf` already reflects accrued interest).

## Expected Output

```
══════════════════════════════════════════════════════════
  Compound v3 USDT Market — Deposit & Withdraw Simulation
  Network : Ethereum Mainnet (Anvil local fork)
══════════════════════════════════════════════════════════

── Initial Balances
  USDT wallet balance : 5000.0 USDT
  cUSDTv3 balance     : 0.0 USDT

── Market Info
  Utilization         : 87.34%
  Supply APR          : 8.1200%

[Step 1] Depositing 1000.0 USDT…
  USDT approved ✓
  simulateContract(supply) — no revert ✓
  supply() tx mined ✓

── Balances After Deposit
  USDT wallet balance : 4000.0 USDT
  cUSDTv3 balance     : 1000.0 USDT

[Step 2] Withdrawing 500.0 USDT…
  simulateContract(withdraw) — no revert ✓
  withdraw() tx mined ✓

── Final Balances
  USDT wallet balance : 4500.0 USDT
  cUSDTv3 balance     : 500.0 USDT
```
