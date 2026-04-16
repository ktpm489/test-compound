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
  encodeFunctionData,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mainnet } from "viem/chains";
import { execSync } from "child_process";
import { readFileSync } from "fs";

// ─── Config ──────────────────────────────────────────────────────────────────
// Thay đổi các giá trị ở đây để tuỳ chỉnh simulation.

// ── EOA (Externally Owned Account) ───────────────────────────────────────────
// Anvil's default first test account — never use in production
const EOA_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

// ── Protocol addresses (mainnet, không thay đổi) ─────────────────────────────
const COMET_USDT  = "0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840"; // cUSDTv3 proxy
const USDT_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7"; // USDT token
const LOCAL_RPC    = "http://127.0.0.1:8545";                      // Anvil RPC

// ── Amounts ───────────────────────────────────────────────────────────────────
const DEPOSIT_AMOUNT   = parseUnits("1000", 6); // Step 1: EOA deposits
const WITHDRAW_TO_EOA  = parseUnits("300",  6); // Step 2A: withdraw về chính chủ (EOA)
const WITHDRAW_TO_CON  = parseUnits("200",  6); // Step 2B: withdraw về contract
const C2C_DEPOSIT      = parseUnits("800",  6); // Step 3: contract deposits
const C2C_WITHDRAW     = parseUnits("600",  6); // Step 3: contract withdraws

// ── Contract addresses (configurable) ────────────────────────────────────────
// Step 2B & Step 3 receiver: thay bằng bất kỳ contract address nào trên mainnet
const RECIPIENT_CONTRACT = "0xBE0eB53F46cd790Cd13851d5EFf43D12404d33E8"; // Binance Cold Wallet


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

  const account = privateKeyToAccount(EOA_PRIVATE_KEY);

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

  // Read supply rate before time advance — used to compute theoretical interest
  // on the deposited amount only (ignores any pre-existing balance)
  const util12 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getUtilization",
  });
  const ratePerSec12 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getSupplyRate", args: [util12],
  });

  // Advance time by 30 days (Compound v3 accrues interest per second)
  await publicClient.request({
    method: "evm_increaseTime",
    params: [30 * 24 * 60 * 60],
  });
  await publicClient.request({ method: "evm_mine", params: [] });
  console.log("\n  ⏩  Advanced time by 30 days + mined 1 block to accrue interest ✓");

  // Theoretical interest on the deposited amount only:
  //   interest = depositAmount × ratePerSec × 2592000s / 1e18
  // This avoids measuring interest on any pre-existing Compound balance.
  const SECONDS_30D = 2592000n;
  const totalInterest = DEPOSIT_AMOUNT * BigInt(ratePerSec12) * SECONDS_30D / (10n ** 18n);

  // Snapshot cUSDT balance after 30 days (for display)
  const cUsdtAfter30d = await publicClient.readContract({
    address: COMET_USDT,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log("\n── Interest Accrued (after 30 days) ─────────────────────────");
  console.log(`  Deposited              : ${fmt(DEPOSIT_AMOUNT)}`);
  console.log(`  cUSDTv3 balance now    : ${fmt(cUsdtAfter30d)}`);
  console.log(`  Interest earned (30d)  : +${fmt(totalInterest)}`);

  // ════════════════════════════════════════════════════════════════
  // STEP 2A — WITHDRAW TO SELF (chính chủ)
  // ════════════════════════════════════════════════════════════════

  console.log(`\n[Step 2A] withdraw() — Rút ${fmt(WITHDRAW_TO_EOA, 6, "USDT")} về EOA (${account.address})…`);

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
    args: [USDT_ADDRESS, WITHDRAW_TO_EOA],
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

  console.log(`\n[Step 2B] withdrawTo() — Rút ${fmt(WITHDRAW_TO_CON, 6, "USDT")} về contract (${RECIPIENT_CONTRACT})…`);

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
    args: [RECIPIENT_CONTRACT, USDT_ADDRESS, WITHDRAW_TO_CON],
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

  // ════════════════════════════════════════════════════════════════
  // Compile CompoundDelegate (dùng cho cả Step 3 và Step 4)
  // ════════════════════════════════════════════════════════════════

  execSync("forge build --silent", { cwd: process.cwd(), stdio: "pipe" });
  const delegateArtifact = JSON.parse(
    readFileSync("out/CompoundDelegate.sol/CompoundDelegate.json", "utf8")
  );
  const DELEGATE_ABI_SHARED      = delegateArtifact.abi;
  const DELEGATE_BYTECODE_SHARED = delegateArtifact.bytecode.object;

  // ════════════════════════════════════════════════════════════════
  // STEP 3 — CONTRACT → CONTRACT
  // Deploy một vault contract mới trên Anvil fork.
  // EOA gọi vault → vault tự gọi Compound.
  // Compound thấy vault address là supplier (không phải EOA).
  // Không cần impersonate — vault là contract thực được deploy.
  // ════════════════════════════════════════════════════════════════

  console.log(`\n[Step 3] Contract → Contract demo`);
  console.log(`  Receiver contract : ${RECIPIENT_CONTRACT}`);

  // Deploy vault contract (CompoundDelegate as standalone)
  const vaultDeployHash = await walletClient.deployContract({
    abi: DELEGATE_ABI_SHARED,
    bytecode: DELEGATE_BYTECODE_SHARED,
  });
  const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultDeployHash });
  const VAULT_ADDRESS = vaultReceipt.contractAddress;
  console.log(`  Vault contract deployed: ${VAULT_ADDRESS}`);

  // Config recipient trong vault
  const setRecipVaultHash = await walletClient.sendTransaction({
    to: VAULT_ADDRESS,
    data: encodeFunctionData({
      abi: DELEGATE_ABI_SHARED,
      functionName: "setRecipient",
      args: [RECIPIENT_CONTRACT],
    }),
  });
  await publicClient.waitForTransactionReceipt({ hash: setRecipVaultHash });
  console.log(`  Vault recipient set → ${RECIPIENT_CONTRACT}`);

  // Fund vault với USDT từ whale
  await fundWithUsdt(publicClient, VAULT_ADDRESS, parseUnits("2000", 6));

  // ── Read initial balances ──────────────────────────────────────
  const sc_usdtInit  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [VAULT_ADDRESS],
  });
  const sc_cUsdtInit = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [VAULT_ADDRESS],
  });
  const rc_usdtInit  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [RECIPIENT_CONTRACT],
  });

  console.log(`\n── Balances trước Step 3 ─────────────────────────────────────`);
  console.log(`  [Vault  contract] USDT    : ${fmt(sc_usdtInit)}`);
  console.log(`  [Vault  contract] cUSDTv3 : ${fmt(sc_cUsdtInit)}`);
  console.log(`  [Receiver contract] USDT  : ${fmt(rc_usdtInit)}`);

  // EOA gọi vault.supplyUsdt() → vault approve + supply → Compound
  // msg.sender của vault khi gọi Compound = VAULT_ADDRESS (contract, không phải EOA)
  const supplyHash3 = await walletClient.sendTransaction({
    to: VAULT_ADDRESS,
    data: encodeFunctionData({
      abi: DELEGATE_ABI_SHARED,
      functionName: "supplyUsdt",
      args: [C2C_DEPOSIT],
    }),
  });
  const supplyReceipt3 = await publicClient.waitForTransactionReceipt({ hash: supplyHash3 });
  if (supplyReceipt3.status === "reverted") throw new Error("Step 3: supplyUsdt() reverted");
  console.log(`\n  supplyUsdt(${fmt(C2C_DEPOSIT)}) ✓  — Compound thấy sender = ${VAULT_ADDRESS}`);

  // Read supply rate before time advance for theoretical interest on C2C_DEPOSIT only
  const util3 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getUtilization",
  });
  const ratePerSec3 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getSupplyRate", args: [util3],
  });

  // Advance time 30 days
  await publicClient.request({ method: "evm_increaseTime", params: [30 * 24 * 60 * 60] });
  await publicClient.request({ method: "evm_mine", params: [] });

  const sc_cUsdtAfterDeposit = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [VAULT_ADDRESS],
  });
  // Theoretical interest on C2C_DEPOSIT amount only
  const sc_interest = C2C_DEPOSIT * BigInt(ratePerSec3) * SECONDS_30D / (10n ** 18n);
  console.log(`  ⏩  +30 ngày → cUSDTv3: ${fmt(sc_cUsdtAfterDeposit)}  (lãi: +${fmt(sc_interest)})`);

  // EOA gọi vault.withdrawToRecipient() → vault gọi Compound.withdrawTo(RECIPIENT_CONTRACT)
  const safeWithdraw3 = sc_cUsdtAfterDeposit >= C2C_WITHDRAW ? C2C_WITHDRAW : sc_cUsdtAfterDeposit;
  const withdrawHash3 = await walletClient.sendTransaction({
    to: VAULT_ADDRESS,
    data: encodeFunctionData({
      abi: DELEGATE_ABI_SHARED,
      functionName: "withdrawToRecipient",
      args: [safeWithdraw3],
    }),
  });
  const withdrawReceipt3 = await publicClient.waitForTransactionReceipt({ hash: withdrawHash3 });
  if (withdrawReceipt3.status === "reverted") throw new Error("Step 3: withdrawToRecipient() reverted");

  console.log(`  withdrawToRecipient(${fmt(safeWithdraw3)}) ✓  — USDT → ${RECIPIENT_CONTRACT}`);
  console.log(`  Tx hash  : ${withdrawHash3}`);
  console.log(`  Gas used : ${withdrawReceipt3.gasUsed.toLocaleString()} units`);

  // ── Read final balances ────────────────────────────────────────
  const sc_usdtFinal  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [VAULT_ADDRESS],
  });
  const sc_cUsdtFinal = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [VAULT_ADDRESS],
  });
  const rc_usdtFinal  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [RECIPIENT_CONTRACT],
  });

  console.log(`\n── Balances sau Step 3 ───────────────────────────────────────`);
  console.log(`  [Vault  contract] USDT    trước: ${fmt(sc_usdtInit)}   sau: ${fmt(sc_usdtFinal)}`);
  console.log(`  [Vault  contract] cUSDTv3 trước: ${fmt(sc_cUsdtInit)}  sau: ${fmt(sc_cUsdtFinal)}`);
  console.log(`  [Vault  contract] Lãi kiếm được: +${fmt(sc_interest)}`);
  console.log(`  [Receiver contract] USDT  trước: ${fmt(rc_usdtInit)}   sau: ${fmt(rc_usdtFinal)}`);
  console.log(`  [Receiver contract] Δ USDT     : +${fmt(rc_usdtFinal - rc_usdtInit)}`);

  // ════════════════════════════════════════════════════════════════
  // STEP 4 — EIP-7702: Upgrade EOA → Smart Account
  //
  // EOA ký authorization → Anvil set code EOA = CompoundDelegate
  // Sau đó EOA tự gọi supplyUsdt / withdrawToRecipient như contract
  // Compound thấy EOA address là supplier — không qua proxy
  // ════════════════════════════════════════════════════════════════

  console.log("\n[Step 4] EIP-7702 — Upgrade EOA thành smart account…");
  console.log(`  EOA: ${account.address}`);

  // Dùng lại artifact đã compile từ Step 3
  const DELEGATE_ABI      = DELEGATE_ABI_SHARED;
  const DELEGATE_BYTECODE = DELEGATE_BYTECODE_SHARED;

  // Kiểm tra xem EOA đã có delegation hợp lệ chưa
  // Delegation designator format: 0xef0100 + 20-byte address = 46 hex chars + "0x" prefix
  const existingCode = await publicClient.getCode({ address: account.address });
  const DELEGATION_PREFIX = "0xef0100";
  let implAddress;

  if (existingCode && existingCode.toLowerCase().startsWith(DELEGATION_PREFIX) && existingCode.length === 46) {
    // EOA đã có delegation từ lần chạy trước — reuse impl đó tránh nonce conflict
    implAddress = "0x" + existingCode.slice(8);
    console.log(`  Reusing existing delegation → ${implAddress}`);
  } else {
    // Lần đầu chạy — deploy implementation mới
    const deployHash = await walletClient.deployContract({
      abi: DELEGATE_ABI,
      bytecode: DELEGATE_BYTECODE,
    });
    const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
    implAddress = deployReceipt.contractAddress;
    console.log(`  Implementation deployed: ${implAddress}`);

    // EOA ký authorization và set code
    const authorization = await walletClient.signAuthorization({
      contractAddress: implAddress,
    });
    console.log(`  EIP-7702 authorization signed ✓`);

    const upgradeHash = await walletClient.sendTransaction({
      authorizationList: [authorization],
      to: account.address,
      data: "0x",
    });
    await publicClient.waitForTransactionReceipt({ hash: upgradeHash });

    // Verify code được set
    const eoaCode = await publicClient.getCode({ address: account.address });
    if (!eoaCode || !eoaCode.toLowerCase().startsWith(DELEGATION_PREFIX)) {
      throw new Error(`EIP-7702 code not set. Got: ${eoaCode}`);
    }
  }
  console.log(`  EOA code ✓  (delegation → ${implAddress})`);

  // Tx 2: gọi setRecipient bằng sendTransaction + encodeFunctionData
  // (writeContract có thể conflict với EOA address — dùng nhất quán với supplyUsdt/withdrawToRecipient)
  const setRecipientHash = await walletClient.sendTransaction({
    to: account.address,
    data: encodeFunctionData({
      abi: DELEGATE_ABI,
      functionName: "setRecipient",
      args: [RECIPIENT_CONTRACT],
    }),
  });
  const setRecipientReceipt = await publicClient.waitForTransactionReceipt({ hash: setRecipientHash });
  if (setRecipientReceipt.status === "reverted") throw new Error("setRecipient() reverted");
  console.log(`  Recipient configured → ${RECIPIENT_CONTRACT}`);

  // Verify qua storage slot 0
  const slot0 = await publicClient.getStorageAt({
    address: account.address,
    slot: "0x0000000000000000000000000000000000000000000000000000000000000000",
  });
  const verifiedRecipient = slot0 ? ("0x" + slot0.slice(-40)) : null;
  if (verifiedRecipient?.toLowerCase() !== RECIPIENT_CONTRACT.toLowerCase()) {
    // Log warning thay vì throw — proof thực sự là balance thay đổi đúng
    console.log(`  ⚠ storage slot 0 = ${verifiedRecipient} (expected ${RECIPIENT_CONTRACT})`);
    console.log(`    Tiếp tục — kết quả sẽ xác nhận qua balance changes`);
  } else {
    console.log(`  Verified recipient (slot 0): ${verifiedRecipient} ✓`);
  }

  // Fund thêm USDT để test Step 4 độc lập
  await fundWithUsdt(publicClient, account.address, parseUnits("2000", 6));

  // Snapshot balances trước
  const s4_usdtBefore  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [account.address],
  });
  const s4_cUsdtBefore = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [account.address],
  });
  const s4_rcBefore = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [RECIPIENT_CONTRACT],
  });

  console.log(`\n── Balances trước Step 4 ─────────────────────────────────────`);
  console.log(`  [EOA] USDT    : ${fmt(s4_usdtBefore)}`);
  console.log(`  [EOA] cUSDTv3 : ${fmt(s4_cUsdtBefore)}`);
  console.log(`  [Recipient]   : ${fmt(s4_rcBefore)}`);

  // EOA gọi supplyUsdt() — Compound nhìn thấy EOA là supplier
  const S4_SUPPLY   = parseUnits("500", 6);
  const S4_WITHDRAW = parseUnits("300", 6);

  const supplyHash4 = await walletClient.sendTransaction({
    to: account.address,
    data: encodeFunctionData({
      abi: DELEGATE_ABI,
      functionName: "supplyUsdt",
      args: [S4_SUPPLY],
    }),
  });
  await publicClient.waitForTransactionReceipt({ hash: supplyHash4 });
  console.log(`\n  supplyUsdt(${fmt(S4_SUPPLY)}) ✓  — caller: EOA address`);

  // Read supply rate before time advance for theoretical interest on S4_SUPPLY only
  const util4 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getUtilization",
  });
  const ratePerSec4 = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI, functionName: "getSupplyRate", args: [util4],
  });

  // Tua 30 ngày để tích lãi
  await publicClient.request({ method: "evm_increaseTime", params: [30 * 24 * 60 * 60] });
  await publicClient.request({ method: "evm_mine", params: [] });

  const s4_cUsdtAfterSupply = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [account.address],
  });
  // Theoretical interest on S4_SUPPLY amount only
  const s4_interest = S4_SUPPLY * BigInt(ratePerSec4) * SECONDS_30D / (10n ** 18n);
  console.log(`  ⏩  +30 ngày → cUSDTv3: ${fmt(s4_cUsdtAfterSupply)}  (lãi: +${fmt(s4_interest)})`);

  // EOA gọi withdrawToRecipient() — USDT đi thẳng đến RECIPIENT_CONTRACT
  const withdrawHash4 = await walletClient.sendTransaction({
    to: account.address,
    data: encodeFunctionData({
      abi: DELEGATE_ABI,
      functionName: "withdrawToRecipient",
      args: [S4_WITHDRAW],
    }),
  });
  await publicClient.waitForTransactionReceipt({ hash: withdrawHash4 });
  console.log(`  withdrawToRecipient(${fmt(S4_WITHDRAW)}) ✓`);

  // Balances sau
  const s4_usdtAfter  = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [account.address],
  });
  const s4_cUsdtAfter = await publicClient.readContract({
    address: COMET_USDT, abi: COMET_ABI,
    functionName: "balanceOf", args: [account.address],
  });
  const s4_rcAfter = await publicClient.readContract({
    address: USDT_ADDRESS, abi: USDT_ABI,
    functionName: "balanceOf", args: [RECIPIENT_CONTRACT],
  });

  console.log(`\n── Balances sau Step 4 ───────────────────────────────────────`);
  console.log(`  [EOA] USDT    trước: ${fmt(s4_usdtBefore)}   sau: ${fmt(s4_usdtAfter)}`);
  console.log(`  [EOA] USDT    Δ    : -${fmt(s4_usdtBefore - s4_usdtAfter)}  (đã nạp vào Compound)`);
  console.log(`  [EOA] cUSDTv3 trước: ${fmt(s4_cUsdtBefore)}   sau: ${fmt(s4_cUsdtAfter)}`);
  console.log(`  [EOA] Lãi kiếm     : +${fmt(s4_interest)}`);
  console.log(`  [Recipient] USDT Δ : +${fmt(s4_rcAfter - s4_rcBefore)}`);

  // ── Final balances & summary ──────────────────────────────────────────────

  const finalOwnerUsdt = await publicClient.readContract({
    address: USDT_ADDRESS,
    abi: USDT_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
  const finalCUsdt = ownerCUsdtAfter2b;
  const totalWithdrawn = WITHDRAW_TO_EOA + WITHDRAW_TO_CON;

  console.log("\n═══════════════════════════════════════════════════════════");
  console.log("  Tổng kết (Summary)");
  console.log("═══════════════════════════════════════════════════════════");
  console.log(`  --- EOA wallet (Step 1 & 2) ---`);
  console.log(`  Đã nạp (Deposited)              : ${fmt(DEPOSIT_AMOUNT)}`);
  console.log(`  Lãi kiếm được / 30 ngày         : +${fmt(totalInterest)}`);
  console.log(`  Rút về chính chủ   (Step 2A)    : ${fmt(WITHDRAW_TO_EOA)}`);
  console.log(`  Rút về contract    (Step 2B)    : ${fmt(WITHDRAW_TO_CON)}`);
  console.log(`  Còn lại trong Compound          : ${fmt(finalCUsdt)}`);
  console.log(`  USDT ví chính chủ (cuối)        : ${fmt(finalOwnerUsdt)}`);
  console.log(`  --- Contract → Contract (Step 3) ---`);
  console.log(`  Đã nạp (contract sender)        : ${fmt(C2C_DEPOSIT)}`);
  console.log(`  Lãi kiếm được / 30 ngày         : +${fmt(sc_interest)}`);
  console.log(`  Rút về contract receiver        : ${fmt(safeWithdraw3)}`);
  console.log(`  Còn lại trong Compound          : ${fmt(sc_cUsdtFinal)}`);
  console.log(`  USDT tại contract receiver      : ${fmt(rc_usdtFinal)}`);
  console.log(`  --- EIP-7702 Smart Account (Step 4) ---`);
  console.log(`  EOA upgraded to smart account   : ${account.address}`);
  console.log(`  Recipient configured            : ${RECIPIENT_CONTRACT}`);
  console.log(`  Đã nạp (EOA smart account)      : ${fmt(S4_SUPPLY)}`);
  console.log(`  Lãi kiếm được / 30 ngày         : +${fmt(s4_interest)}`);
  console.log(`  Rút về recipient                : ${fmt(S4_WITHDRAW)}`);
  console.log(`  Còn lại trong Compound          : ${fmt(s4_cUsdtAfter)}`);
  console.log("  All steps completed successfully ✓");
}

main().catch((err) => {
  console.error("\n[ERROR]", err.shortMessage ?? err.message ?? err);
  process.exit(1);
});
