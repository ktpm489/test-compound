# Compound v3 — USDT Market Simulation (viem + Anvil)

Simulate **deposit (supply)** and **withdraw** on the Compound v3 USDT market on Ethereum Mainnet using a local Anvil fork.

## Contract Addresses (Mainnet)

| Role | Address |
|---|---|
| cUSDTv3 Comet Proxy | `0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840` |
| USDT | `0xdAC17F958D2ee523a2206206994597C13D831ec7` |
| Sender contract (Step 3) | `0x5a52E96BAcdaBb82fd05763E25335261B270Efcb` (Binance Hot Wallet 4) |
| Receiver contract (Step 2B & 3) | `0xBE0eB53F46cd790Cd13851d5EFf43D12404d33E8` (Binance Cold Wallet) |

## Prerequisites

- **Node.js ≥ 18**
- **Anvil** (part of Foundry) — `curl -L https://foundry.paradigm.xyz | bash && foundryup`

## Setup

```bash
npm install
```

## Step 1 — Compile Contract (EIP-7702)

```bash
forge build
```

Tạo ra `out/CompoundDelegate.sol/CompoundDelegate.json` — script JS đọc ABI + bytecode từ đây.

## Step 2 — Start Anvil Fork

No API key needed — use a free public RPC:

cast block-number --rpc-url https://eth.llamarpc.com -> lay block number

```bash
# Option A: Ankr (recommended)
anvil --fork-url https://rpc.ankr.com/eth --fork-block-number 24890798 --chain-id 1 --hardfork prague

# Option B: PublicNode
anvil --fork-url https://ethereum-rpc.publicnode.com --fork-block-number 24890798 --chain-id 1 --hardfork prague
```

> `--hardfork prague` bật EIP-7702 (Pectra). Cần thiết cho Step 4.

Anvil will log its RPC endpoint: `http://127.0.0.1:8545`

> **Note:** Both RPCs above are non-archive nodes. They only serve recent blocks.
> Use a block number close to the current chain tip (check with `cast block-number --rpc-url https://rpc.ankr.com/eth`).

## Step 3 — Run the Simulation

```bash
node compound_usdt.js
```

## Configuration

Tất cả giá trị có thể tuỳ chỉnh nằm trong phần `Config` ở đầu file [compound_usdt.js](compound_usdt.js):

| Constant | Mô tả | Mặc định |
|---|---|---|
| `EOA_PRIVATE_KEY` | Private key của EOA test (Anvil default) | `0xac09...` |
| `DEPOSIT_AMOUNT` | EOA nạp bao nhiêu USDT | `1000` |
| `WITHDRAW_TO_EOA` | EOA rút về chính mình (Step 2A) | `300` |
| `WITHDRAW_TO_CON` | EOA rút về contract (Step 2B) | `200` |
| `RECIPIENT_CONTRACT` | **Contract address nhận USDT** (Step 2B & 3) | Binance Cold Wallet |
| `SENDER_CONTRACT` | Contract address bị impersonate (Step 3) | Binance Hot Wallet 4 |
| `C2C_DEPOSIT` | Contract sender nạp bao nhiêu USDT | `800` |
| `C2C_WITHDRAW` | Contract sender rút bao nhiêu USDT | `600` |

Ví dụ đổi contract nhận sang Uniswap V3 Router:
```js
const RECIPIENT_CONTRACT = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
```

## What the Script Does

```
Step 0   Fund EOA via whale impersonation (Anvil-only trick)
         └─ Impersonate Binance hot wallet, transfer 5000 USDT to EOA

Step 1   EOA deposit (supply) 1000 USDT into Compound v3
         ├─ Reset USDT allowance to 0  (USDT quirk — mandatory)
         ├─ Approve Comet to spend USDT
         ├─ simulateContract(supply)   ← dry-run, no gas spent
         └─ writeContract(supply)      ← actual tx on the fork

         ⏩  Advance time 30 days (evm_increaseTime + evm_mine)
            Interest accrues passively — no extra tx needed

Step 2A  EOA → EOA: withdraw() 300 USDT về chính chủ
         ├─ USDT arrives back in the EOA wallet
         └─ Balance report: trước / sau / delta

Step 2B  EOA → Contract: withdrawTo() 200 USDT về RECIPIENT_CONTRACT
         ├─ USDT arrives at RECIPIENT_CONTRACT (contract, not EOA)
         └─ Balance report: trước / sau / delta

Step 3   Contract → Contract (cả sender lẫn receiver đều là contract)
         ├─ anvil_setBalance   → cấp ETH cho SENDER_CONTRACT (gas)
         ├─ anvil_impersonateAccount → Anvil ký tx thay SENDER_CONTRACT
         ├─ Fund SENDER_CONTRACT 2000 USDT từ whale
         ├─ SENDER_CONTRACT approve + supply(800 USDT) → Compound
         ├─ ⏩  Tua thêm 30 ngày → lãi tích lũy cho SENDER_CONTRACT
         ├─ SENDER_CONTRACT withdrawTo(RECIPIENT_CONTRACT, 600 USDT)
         ├─ Balance report: sender trước/sau, receiver trước/sau, lãi
         └─ anvil_stopImpersonatingAccount

Step 4   EIP-7702: Upgrade EOA → Smart Account
         ├─ forge build → compile CompoundDelegate.sol
         ├─ Deploy implementation contract (code template)
         ├─ EOA ký signAuthorization({ contractAddress: impl })
         ├─ Gửi EIP-7702 tx: set EOA code + setRecipient(RECIPIENT_CONTRACT)
         ├─ EOA giờ có code — gọi supplyUsdt() trực tiếp vào EOA address
         ├─ Compound thấy EOA là supplier (address(this) == EOA)
         ├─ ⏩  Tua 30 ngày
         ├─ EOA gọi withdrawToRecipient() → USDT đến RECIPIENT_CONTRACT
         └─ Balance report + lãi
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

| Function | Caller | Recipient | Use case |
|---|---|---|---|
| `supply(asset, amount)` | EOA hoặc contract | — | Nạp vào Compound |
| `withdraw(asset, amount)` | EOA hoặc contract | `msg.sender` | Rút về chính mình |
| `withdrawTo(to, asset, amount)` | EOA hoặc contract | Bất kỳ địa chỉ / contract | Rút về địa chỉ khác |

### Contract-to-Contract trên Anvil

Anvil cho phép **impersonate** bất kỳ địa chỉ nào — kể cả contract — bằng `anvil_impersonateAccount`. Contract không có private key, nhưng Anvil sẽ ký thay:

```js
// 1. Cấp ETH để trả gas
await publicClient.request({
  method: "anvil_setBalance",
  params: [CONTRACT_ADDR, "0x56BC75E2D63100000"], // 100 ETH
});

// 2. Bật impersonation
await publicClient.request({
  method: "anvil_impersonateAccount",
  params: [CONTRACT_ADDR],
});

// 3. Tạo walletClient với account = contract address
const contractWallet = createWalletClient({
  account: CONTRACT_ADDR,
  chain: mainnet,
  transport: http(LOCAL_RPC),
});

// 4. Gửi tx bình thường — Anvil ký thay contract
await contractWallet.writeContract({ ... });

// 5. Tắt impersonation khi xong
await publicClient.request({
  method: "anvil_stopImpersonatingAccount",
  params: [CONTRACT_ADDR],
});
```

USDT is the **base asset** of this Comet instance.  
`balanceOf` already reflects accrued interest in real-time — no cToken exchange-rate math needed.

### EIP-7702 — EOA thành Smart Account

EIP-7702 (Pectra, tháng 5/2025) cho phép EOA **tạm thời set code** của mình thành một contract, mà không cần deploy contract mới hay chuyển tài sản.

```
Truyền thống:  EOA ──────────────────────→ Compound
EIP-7702:      EOA (có code) ────────────→ Compound   ← address(this) vẫn là EOA
Proxy cũ:      EOA → ProxyContract ──────→ Compound   ← address(this) là proxy
```

**Cách hoạt động:**

```js
// 1. Deploy implementation (chỉ là code template, không giữ state)
const { contractAddress: impl } = await publicClient.waitForTransactionReceipt({
  hash: await walletClient.deployContract({ abi, bytecode }),
});

// 2. EOA ký authorization
const authorization = await walletClient.signAuthorization({
  contractAddress: impl,
});

// 3. Gửi EIP-7702 tx — set code + gọi hàm trong cùng 1 tx
await walletClient.sendTransaction({
  authorizationList: [authorization],
  to: account.address,          // gọi vào chính EOA
  data: encodeFunctionData({
    abi,
    functionName: "setRecipient",
    args: [recipientAddress],
  }),
});

// 4. EOA giờ có code — gọi như contract bình thường
await walletClient.sendTransaction({
  to: account.address,
  data: encodeFunctionData({ abi, functionName: "supplyUsdt", args: [amount] }),
});
```

**Điểm khác biệt với proxy contract:**

| | Proxy truyền thống | EIP-7702 |
|---|---|---|
| Address Compound thấy | Proxy address | **EOA address** |
| Cần deploy contract mới | Có | Chỉ cần deploy implementation |
| Storage | Trong proxy | **Trong EOA** |
| Có thể revoke | Không | Có (sign lại với `address(0)`) |
| Cần chuyển tài sản | Có | Không |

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

[Step 2A] withdraw() — Rút 300.0 USDT về EOA…
  Tx hash  : 0xabc...
  Gas used : ~65,000 units

  Balances (EOA):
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
