// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/**
 * @title  CompoundDelegate
 * @notice EIP-7702 delegate contract for Compound v3 USDT operations.
 *
 * Khi một EOA set code về contract này qua EIP-7702:
 *  - address(this) == EOA address
 *  - Storage slot 0 (recipient) nằm trong EOA's own storage
 *  - Compound thấy EOA là người supply — không phải contract trung gian
 *
 * EOA có thể:
 *  1. setRecipient(addr)       — config địa chỉ nhận bất kỳ
 *  2. supplyUsdt(amount)       — nạp USDT vào Compound
 *  3. withdrawToRecipient(amt) — rút về recipient đã config
 */

interface IComet {
    function supply(address asset, uint256 amount) external;
    function withdrawTo(address to, address asset, uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}

// USDT approve() không trả bool — dùng interface riêng tránh revert decode
interface IUSDT {
    function approve(address spender, uint256 amount) external;
    function allowance(address owner, address spender) external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
}

contract CompoundDelegate {
    // ── Storage slot 0 — nằm trong EOA's storage sau EIP-7702 ────
    address public recipient;

    // ── Protocol constants (mainnet) ─────────────────────────────
    IComet constant COMET = IComet(0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840);
    IUSDT  constant USDT  = IUSDT(0xdAC17F958D2ee523a2206206994597C13D831ec7);

    // ── Config ───────────────────────────────────────────────────

    /// @notice Set địa chỉ nhận khi withdraw. Có thể là EOA hoặc contract.
    function setRecipient(address _recipient) external {
        require(_recipient != address(0), "zero address");
        recipient = _recipient;
    }

    // ── Compound operations ──────────────────────────────────────

    /// @notice Nạp USDT vào Compound v3. Tự xử lý USDT approve quirk.
    function supplyUsdt(uint256 amount) external {
        // USDT quirk: reset về 0 trước nếu allowance != 0
        if (USDT.allowance(address(this), address(COMET)) > 0) {
            USDT.approve(address(COMET), 0);
        }
        USDT.approve(address(COMET), amount);
        COMET.supply(address(USDT), amount);
    }

    /// @notice Rút USDT từ Compound về recipient đã được config.
    function withdrawToRecipient(uint256 amount) external {
        require(recipient != address(0), "recipient not set");
        COMET.withdrawTo(recipient, address(USDT), amount);
    }

    // ── View helpers ─────────────────────────────────────────────

    function usdtBalance() external view returns (uint256) {
        return USDT.balanceOf(address(this));
    }

    function cUsdtBalance() external view returns (uint256) {
        return COMET.balanceOf(address(this));
    }
}
