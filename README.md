# Compound v3 — USDT Market Simulation (viem + Anvil)

Simulate **deposit (supply)** and **withdraw** on the Compound v3 USDT market on Ethereum Mainnet using a local Anvil fork.

## Contract Addresses (Mainnet)

| Contract | Address |
|---|---|
| cUSDTv3 Comet Proxy | `0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840` |
| USDT | `0xdAC17F958D2ee523a2206206994597C13D831ec7` |
| Recipient Contract (demo) | `0xBE0eB53F46cd790Cd13851d5EFf43D12404d33E8` |

## Prerequisites

- **Node.js ≥ 18**
- **Anvil** (part of Foundry) — `curl -L https://foundry.paradigm.xyz | bash && foundryup`

## Setup

```bash
npm install
```

## Step 1 — Start Anvil Fork

No API key needed — use a free public RPC:

```bash
# Option A: Ankr (recommended)
anvil --fork-url https://rpc.ankr.com/eth --fork-block-number 24890798 --chain-id 1

# Option B: PublicNode
anvil --fork-url https://ethereum-rpc.publicnode.com --fork-block-number 24890798 --chain-id 1
```

Anvil will log its RPC endpoint: `http://127.0.0.1:8545`

> **Note:** Both RPCs above are non-archive nodes. They only serve recent blocks.
> Use a block number close to the current chain tip (check with `cast block-number --rpc-url https://rpc.ankr.com/eth`).

## Step 2 — Run the Simulation

```bash
node compound_usdt.js
```

## What the Script Does

```
Step 0   Fund test wallet via whale impersonation (Anvil-only trick)
         └─ Impersonate Binance hot wallet, transfer 5000 USDT

Step 1   Deposit (supply) 1000 USDT into Compound v3
         ├─ Reset USDT allowance to 0  (USDT quirk — mandatory)
         ├─ Approve Comet to spend USDT
         ├─ simulateContract(supply)   ← dry-run, no gas spent
         └─ writeContract(supply)      ← actual tx on the fork

         ⏩  Advance time 30 days (evm_increaseTime + evm_mine)
            Interest accrues passively — no extra tx needed

Step 2A  withdraw() → chính chủ (300 USDT)
         ├─ USDT arrives back in the test wallet
         └─ Balance report: trước / sau / delta

Step 2B  withdrawTo() → contract address (200 USDT)
         ├─ USDT arrives at 0xBE0eB...8e3643 (contract, not EOA)
         └─ Balance report: trước / sau / delta
```

## Interest Calculation — Is It Accurate?

Yes. Compound v3's `balanceOf` computes interest **live and on-the-fly**:

```
balanceOf(account) = principal × baseSupplyIndex(now) / baseIndexScale
```

`baseSupplyIndex(now)` includes all elapsed seconds since last accrual — no extra transaction needed. After `evm_increaseTime(30 days)` + `evm_mine`, reading `balanceOf` returns the real accrued amount.

**Rough estimate at ~4% APY (typical for cUSDTv3):**

```
1000 USDT × 4% × (30 / 365) ≈ 3.29 USDT earned in 30 days
```

The script reads the **actual on-chain supply rate** via `getSupplyRate(getUtilization())` from the forked block, so the number shown reflects the real protocol state at that block.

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

### withdraw vs withdrawTo (Compound v3)

| Function | Recipient | Use case |
|---|---|---|
| `withdraw(asset, amount)` | `msg.sender` (chính chủ) | Rút về ví của mình |
| `withdrawTo(to, asset, amount)` | Any address / contract | Rút về ví hoặc contract khác |
| `supply(asset, amount)` | — | Nạp vào Compound |

USDT is the **base asset** of this Comet instance.  
`balanceOf` already reflects accrued interest in real-time — no cToken exchange-rate math needed.

## Expected Output

```
═══════════════════════════════════════════════════════════
  Compound v3 USDT Market — Deposit & Withdraw Simulation
  Network : Ethereum Mainnet (Anvil local fork)
═══════════════════════════════════════════════════════════

[Step 0] Funding test wallet with USDT via whale impersonation…
  [fund] Transferred 5000.0 USDT to test wallet ✓

── Initial Balances ──────────────────────────────────────────
  USDT wallet balance : 5000.0 USDT
  cUSDTv3 balance     : 0.0 USDT (Compound deposit)

── Market Info ───────────────────────────────────────────────
  Utilization         : ~85%
  Supply APR          : ~4.00%

[Step 1] Depositing 1000.0 USDT into Compound v3 USDT market…
  USDT approved to Comet ✓
  simulateContract(supply) — no revert ✓
  supply() tx mined ✓

── Balances After Deposit ────────────────────────────────────
  USDT wallet balance : 4000.0 USDT
  cUSDTv3 balance     : 1000.0 USDT

  ⏩  Advanced time by 30 days + mined 1 block to accrue interest ✓

── Interest Accrued (after 30 days) ─────────────────────────
  Deposited              : 1000.0 USDT
  cUSDTv3 balance now    : 1003.287 USDT
  Interest earned (30d)  : +3.287 USDT

[Step 2A] withdraw() — Rút 300.0 USDT về chính chủ…
  Tx hash  : 0xabc...
  Gas used : ~65,000 units

  Balances (chính chủ):
    USDT  trước  : 4000.0 USDT
    USDT  sau    : 4300.0 USDT
    Δ USDT       : +300.0 USDT
    cUSDTv3 trước: 1003.287 USDT
    cUSDTv3 sau  : 703.287 USDT
    Δ cUSDTv3    : -300.0 USDT

[Step 2B] withdrawTo() — Rút 200.0 USDT về contract…
  Tx hash  : 0xdef...
  Gas used : ~70,000 units

  Balances (contract recipient):
    USDT  trước  : (existing balance)
    USDT  sau    : (existing balance + 200.0)
    Δ USDT       : +200.0 USDT

═══════════════════════════════════════════════════════════
  Tổng kết (Summary)
═══════════════════════════════════════════════════════════
  Đã nạp (Deposited)              : 1000.0 USDT
  Lãi kiếm được / 30 ngày         : +3.287 USDT
  Rút về chính chủ (Step 2A)      : 300.0 USDT
  Rút về contract  (Step 2B)      : 200.0 USDT
  Tổng đã rút                     : 500.0 USDT
  Còn lại trong Compound          : 503.287 USDT
  All steps completed successfully ✓
```
