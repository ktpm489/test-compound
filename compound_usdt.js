/**
 * Compound v3 (Comet) — USDT Market on Ethereum Mainnet
 * Simulate deposit (supply) and withdraw with viem + Anvil local fork
 *
 * Contract addresses (mainnet):
 *   cUSDTv3 Comet Proxy : 0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840
 *   USDT                : 0xdAC17F958D2ee523a2206206994597C13D831ec7
 *
 * Setup:
 *   npm install viem
 *   anvil --fork-url https://mainnet.infura.io/v3/YOUR_KEY --fork-block-number 21000000
 *
 * Run:
 *   node compound_usdt.js
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  parseUnits,
  formatUnits,
  getContract,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mainnet } from "viem/chains";

// ─── Config ──────────────────────────────────────────────────────────────────

// Anvil's default first test account — never use in production
const PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

// Compound v3 cUSDTv3 proxy (mainnet, fixed — won't change after upgrades)
const COMET_USDT = "0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840";

// USDT on Ethereum mainnet (6 decimals)
const USDT_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7";

// Anvil local fork RPC
const LOCAL_RPC = "http://127.0.0.1:8545";

// Amount to deposit: 1000 USDT
const DEPOSIT_AMOUNT = parseUnits("1000", 6);
// Contract address that will receive the withdrawn USDT
// Using Binance Cold Wallet — a well-known mainnet contract
const RECIPIENT_CONTRACT = "0xBE0eB53F46cd790Cd13851d5EFf43D12404d33E8";

// ─── ABIs ────────────────────────────────────────────────────────────────────

/**
 * USDT has a non-standard ERC-20: approve() returns void (not bool),
 * and requires resetting allowance to 0 before setting a new value.
 * We list only the functions we need.
 */
const USDT_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    // USDT approve does NOT return a bool — intentional void signature
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
];

/**
 * Minimal Compound v3 Comet ABI for supply, withdraw, and balance reads.
 * Always interact via the proxy address, not the implementation.
 */
const COMET_ABI = [
  // Supply (deposit) a base asset or collateral
  {
    name: "supply",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  // Withdraw a base asset or collateral to caller
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  // Withdraw to a specific address (e.g. a contract)
  {
    name: "withdrawTo",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  // cUSDTv3 balance (base asset supplied, accrues interest)
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  // Collateral balance (for non-base assets like ETH, WBTC)
  {
    name: "collateralBalanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "account", type: "address" },
      { name: "asset", type: "address" },
    ],
    outputs: [{ name: "", type: "uint128" }],
  },
  // Current supply APR numerator (scale: 1e18)
  {
    name: "getSupplyRate",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "utilization", type: "uint256" }],
    outputs: [{ name: "", type: "uint64" }],
  },
  // Protocol utilization
  {
    name: "getUtilization",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmt(amount, decimals = 6, symbol = "USDT") {
  return `${formatUnits(amount, decimals)} ${symbol}`;
}

/**
 * Fund a test wallet with USDT by impersonating a known whale on the Anvil fork.
 * This is only possible on a local fork — never on real mainnet.
 */
async function fundWithUsdt(publicClient, targetAddress, amount) {
  // Binance hot wallet — holds billions of USDT on mainnet
  const WHALE = "0xF977814e90dA44bFA03b6295A0616a897441aceC";

  // Anvil: impersonate the whale
  await publicClient.request({
    // @ts-ignore — anvil-specific RPC method
    method: "anvil_impersonateAccount",
    params: [WHALE],
  });

  const whaleWallet = createWalletClient({
    account: WHALE,
    chain: mainnet,
    transport: http(LOCAL_RPC),
  });

  const usdt = getContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    client: whaleWallet,
  });

  const hash = await usdt.write.approve([targetAddress, amount]);
  console.log(`  [fund] Whale approved ${fmt(amount)} to test wallet`);

  // Now transfer — use a direct transfer ABI call
  const transferAbi = [
    {
      name: "transfer",
      type: "function",
      stateMutability: "nonpayable",
      inputs: [
        { name: "to", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      outputs: [],
    },
  ];

  const whaleClient2 = createWalletClient({
    account: WHALE,
    chain: mainnet,
    transport: http(LOCAL_RPC),
  });

  await whaleClient2.writeContract({
    address: USDT_ADDRESS,
    abi: transferAbi,
    functionName: "transfer",
    args: [targetAddress, amount],
  });

  console.log(`  [fund] Transferred ${fmt(amount)} to test wallet ✓`);

  await publicClient.request({
    // @ts-ignore
    method: "anvil_stopImpersonatingAccount",
    params: [WHALE],
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("═══════════════════════════════════════════════════════════");
  console.log("  Compound v3 USDT Market — Deposit & Withdraw Simulation");
  console.log("  Network : Ethereum Mainnet (Anvil local fork)");
  console.log(`  Comet   : ${COMET_USDT}`);
  console.log(`  USDT    : ${USDT_ADDRESS}`);
  console.log("═══════════════════════════════════════════════════════════\n");

  // ── Clients ──────────────────────────────────────────────────────────────

  const publicClient = createPublicClient({
    chain: mainnet,
    transport: http(LOCAL_RPC),
  });

  const account = privateKeyToAccount(PRIVATE_KEY);

  const walletClient = createWalletClient({
    account,
    chain: mainnet,
    transport: http(LOCAL_RPC),
  });

  console.log(`Wallet address: ${account.address}`);

  // ── Fund test wallet with USDT from a whale ───────────────────────────────

  console.log("\n[Step 0] Funding test wallet with USDT via whale impersonation…");
  await fundWithUsdt(publicClient, account.address, parseUnits("5000", 6));

  // ── Read initial balances ─────────────────────────────────────────────────

  const initialUsdt = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  const initialCUsdt = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log("\n── Initial Balances ─────────────────────────────────────────");
  console.log(`  USDT wallet balance : ${fmt(initialUsdt)}`);
  console.log(`  cUSDTv3 balance     : ${fmt(initialCUsdt)} (Compound deposit)`);

  // ── Fetch market info ─────────────────────────────────────────────────────

  const utilization = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "getUtilization",
  });

  const supplyRateRaw = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "getSupplyRate",
    args: [utilization],
  });

  // supplyRate is per-second in 1e18 scale; annualize it
  const SECONDS_PER_YEAR = 31_536_000n;
  const supplyAPR =
    (Number(supplyRateRaw) * Number(SECONDS_PER_YEAR)) / 1e18;

  console.log("\n── Market Info ──────────────────────────────────────────────");
  console.log(
    `  Utilization         : ${(Number(utilization) / 1e18 * 100).toFixed(2)}%`
  );
  console.log(`  Supply APR          : ${(supplyAPR * 100).toFixed(4)}%`);

  // ════════════════════════════════════════════════════════════════
  // STEP 1 — DEPOSIT (supply)
  // ════════════════════════════════════════════════════════════════

  console.log(
    `\n[Step 1] Depositing ${fmt(DEPOSIT_AMOUNT)} into Compound v3 USDT market…`
  );

  /**
   * USDT quirk: if there is any existing non-zero allowance, you MUST
   * first reset it to 0 before setting a new amount, or the tx reverts.
   * This is the Tether-specific approve behavior.
   */
  const existingAllowance = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "allowance",
    args: [account.address, COMET_USDT],
  });

  if (existingAllowance > 0n) {
    console.log(
      `  USDT quirk: existing allowance ${fmt(existingAllowance)} — resetting to 0 first…`
    );
    const resetHash = await walletClient.writeContract({
      address: USDT_ADDRESS,
      abi: USDT_ABI,
      functionName: "approve",
      args: [COMET_USDT, 0n],
    });
    await publicClient.waitForTransactionReceipt({ hash: resetHash });
    console.log("  Allowance reset ✓");
  }

  // Approve Comet to spend USDT
  const approveHash = await walletClient.writeContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "approve",
    args: [COMET_USDT, DEPOSIT_AMOUNT],
  });
  await publicClient.waitForTransactionReceipt({ hash: approveHash });
  console.log(`  USDT approved to Comet: ${fmt(DEPOSIT_AMOUNT)} ✓`);

  // Simulate the supply call first (read-only, no gas)
  const { request: supplyRequest } = await publicClient.simulateContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "supply",
    args: [USDT_ADDRESS, DEPOSIT_AMOUNT],
    account: account.address,
  });
  console.log("  simulateContract(supply) — no revert ✓");

  // Execute the supply
  const supplyHash = await walletClient.writeContract(supplyRequest);
  const supplyReceipt = await publicClient.waitForTransactionReceipt({
    hash: supplyHash,
  });

  console.log(`  supply() tx mined ✓`);
  console.log(`  Tx hash  : ${supplyHash}`);
  console.log(`  Gas used : ${supplyReceipt.gasUsed.toLocaleString()} units`);

  // ── Balances after deposit ────────────────────────────────────────────────

  const afterDepositUsdt = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  const afterDepositCUsdt = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log("\n── Balances After Deposit ───────────────────────────────────");
  console.log(`  USDT wallet balance : ${fmt(afterDepositUsdt)}`);
  console.log(`  cUSDTv3 balance     : ${fmt(afterDepositCUsdt)}`);
  console.log(
    `  Δ USDT              : -${fmt(initialUsdt - afterDepositUsdt)}`
  );
  console.log(
    `  Δ cUSDTv3           : +${fmt(afterDepositCUsdt - initialCUsdt)}`
  );

  // ════════════════════════════════════════════════════════════════
  // Advance time so interest accrues before any withdrawal
  // ════════════════════════════════════════════════════════════════

  // Advance time by 30 days (Compound v3 accrues interest per second)
  await publicClient.request({
    method: "evm_increaseTime",
    params: [30 * 24 * 60 * 60],
  });
  await publicClient.request({ method: "evm_mine", params: [] });
  console.log("\n  ⏩  Advanced time by 30 days + mined 1 block to accrue interest ✓");

  // Snapshot cUSDT balance after 30 days — this is what accrued interest looks like
  const cUsdtAfter30d = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
  const totalInterest = cUsdtAfter30d > DEPOSIT_AMOUNT
    ? cUsdtAfter30d - DEPOSIT_AMOUNT
    : 0n;

  console.log("\n── Interest Accrued (after 30 days) ─────────────────────────");
  console.log(`  Deposited              : ${fmt(DEPOSIT_AMOUNT)}`);
  console.log(`  cUSDTv3 balance now    : ${fmt(cUsdtAfter30d)}`);
  console.log(`  Interest earned (30d)  : +${fmt(totalInterest)}`);

  // ════════════════════════════════════════════════════════════════
  // STEP 2A — WITHDRAW TO SELF (chính chủ)
  // ════════════════════════════════════════════════════════════════

  const WITHDRAW_SELF = parseUnits("300", 6);

  console.log(`\n[Step 2A] withdraw() — Rút ${fmt(WITHDRAW_SELF, 6, "USDT")} về chính chủ (${account.address})…`);

  const selfUsdtBefore = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
  const selfCUsdtBefore = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  const { request: withdrawSelfRequest } = await publicClient.simulateContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "withdraw",
    args: [USDT_ADDRESS, WITHDRAW_SELF],
    account: account.address,
  });
  const withdrawSelfHash = await walletClient.writeContract(withdrawSelfRequest);
  const withdrawSelfReceipt = await publicClient.waitForTransactionReceipt({ hash: withdrawSelfHash });

  const selfUsdtAfter = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
  const selfCUsdtAfter = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log(`  Tx hash        : ${withdrawSelfHash}`);
  console.log(`  Gas used       : ${withdrawSelfReceipt.gasUsed.toLocaleString()} units`);
  console.log(`\n  Balances (chính chủ):`);
  console.log(`    USDT  trước  : ${fmt(selfUsdtBefore)}`);
  console.log(`    USDT  sau    : ${fmt(selfUsdtAfter)}`);
  console.log(`    Δ USDT       : +${fmt(selfUsdtAfter - selfUsdtBefore)}`);
  console.log(`    cUSDTv3 trước: ${fmt(selfCUsdtBefore)}`);
  console.log(`    cUSDTv3 sau  : ${fmt(selfCUsdtAfter)}`);
  console.log(`    Δ cUSDTv3    : -${fmt(selfCUsdtBefore - selfCUsdtAfter)}`);

  // ════════════════════════════════════════════════════════════════
  // STEP 2B — WITHDRAW TO CONTRACT ADDRESS
  // ════════════════════════════════════════════════════════════════

  const WITHDRAW_CONTRACT = parseUnits("200", 6);

  console.log(`\n[Step 2B] withdrawTo() — Rút ${fmt(WITHDRAW_CONTRACT, 6, "USDT")} về contract (${RECIPIENT_CONTRACT})…`);

  const recipientUsdtBefore = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [RECIPIENT_CONTRACT],
  });
  const ownerCUsdtBefore2b = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  const { request: withdrawToRequest } = await publicClient.simulateContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "withdrawTo",
    args: [RECIPIENT_CONTRACT, USDT_ADDRESS, WITHDRAW_CONTRACT],
    account: account.address,
  });
  const withdrawToHash = await walletClient.writeContract(withdrawToRequest);
  const withdrawToReceipt = await publicClient.waitForTransactionReceipt({ hash: withdrawToHash });

  const recipientUsdtAfter = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [RECIPIENT_CONTRACT],
  });
  const ownerCUsdtAfter2b = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log(`  Tx hash        : ${withdrawToHash}`);
  console.log(`  Gas used       : ${withdrawToReceipt.gasUsed.toLocaleString()} units`);
  console.log(`\n  Balances (contract recipient):`);
  console.log(`    USDT  trước  : ${fmt(recipientUsdtBefore)}`);
  console.log(`    USDT  sau    : ${fmt(recipientUsdtAfter)}`);
  console.log(`    Δ USDT       : +${fmt(recipientUsdtAfter - recipientUsdtBefore)}`);
  console.log(`\n  Balances (owner cUSDTv3):`);
  console.log(`    cUSDTv3 trước: ${fmt(ownerCUsdtBefore2b)}`);
  console.log(`    cUSDTv3 sau  : ${fmt(ownerCUsdtAfter2b)}`);
  console.log(`    Δ cUSDTv3    : -${fmt(ownerCUsdtBefore2b - ownerCUsdtAfter2b)}`);

  // ── Final balances & summary ──────────────────────────────────────────────

  const finalOwnerUsdt = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
  const finalCUsdt = ownerCUsdtAfter2b;
  const totalWithdrawn = WITHDRAW_SELF + WITHDRAW_CONTRACT;

  console.log("\n═══════════════════════════════════════════════════════════");
  console.log("  Tổng kết (Summary)");
  console.log("═══════════════════════════════════════════════════════════");
  console.log(`  Đã nạp (Deposited)              : ${fmt(DEPOSIT_AMOUNT)}`);
  console.log(`  Lãi kiếm được / 30 ngày         : +${fmt(totalInterest)}`);
  console.log(`  Rút về chính chủ (Step 2A)      : ${fmt(WITHDRAW_SELF)}`);
  console.log(`  Rút về contract  (Step 2B)      : ${fmt(WITHDRAW_CONTRACT)}`);
  console.log(`  Tổng đã rút                     : ${fmt(totalWithdrawn)}`);
  console.log(`  Còn lại trong Compound          : ${fmt(finalCUsdt)}`);
  console.log(`  USDT ví chính chủ (cuối)        : ${fmt(finalOwnerUsdt)}`);
  console.log(`  USDT tại contract recipient     : ${fmt(recipientUsdtAfter)}`);
  console.log("  All steps completed successfully ✓");
}

main().catch((err) => {
  console.error("\n[ERROR]", err.shortMessage ?? err.message ?? err);
  process.exit(1);
});
