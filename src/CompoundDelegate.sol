// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/**
 * @title  CompoundDelegate
 * @notice EIP-7702 delegate contract for Compound v3 USDT operations.
 *
 * Khi mot EOA set code ve contract nay qua EIP-7702:
 *  - address(this) == EOA address
 *  - Storage slots nam trong EOA's own storage
 *  - Compound thay EOA la nguoi supply -- khong qua contract trung gian
 *
 * Relayer pattern:
 *  - EOA chi ky EIP-7702 authorization (off-chain, khong tra gas)
 *  - Relayer submit tx len chain va tra gas thay EOA
 *  - Owner hoac relayer deu co the goi cac operation functions
 */

interface IComet {
    function supply(address asset, uint256 amount) external;
    function withdrawTo(address to, address asset, uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}

interface IUSDT {
    function approve(address spender, uint256 amount) external;
    function allowance(address owner, address spender) external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
}

contract CompoundDelegate {
    // slot 0 -- dia chi nhan USDT khi withdraw
    address public recipient;
    // slot 1 -- EOA address (chu tai khoan)
    address public owner;
    // slot 2 -- dia chi duoc uy quyen submit tx thay owner
    address public relayer;

    IComet constant COMET = IComet(0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840);
    IUSDT  constant USDT  = IUSDT(0xdAC17F958D2ee523a2206206994597C13D831ec7);

    modifier authorized() {
        require(msg.sender == owner || msg.sender == relayer);
        _;
    }

    /// @notice Set owner + relayer sau khi EIP-7702 delegation duoc set. Chi goi mot lan.
    function initialize(address newOwner, address newRelayer) external {
        require(owner == address(0));
        require(newOwner != address(0));
        owner = newOwner;
        if (newRelayer != address(0)) relayer = newRelayer;
    }

    /// @notice Cap nhat relayer. Chi owner duoc goi.
    function setRelayer(address newRelayer) external {
        require(msg.sender == owner);
        relayer = newRelayer;
    }

    /// @notice Set dia chi nhan khi withdraw. Owner hoac relayer co the goi.
    function setRecipient(address newRecipient) external authorized {
        require(newRecipient != address(0));
        recipient = newRecipient;
    }

    /// @notice Nap USDT vao Compound v3. Owner hoac relayer co the goi.
    function supplyUsdt(uint256 amount) external authorized {
        if (USDT.allowance(address(this), address(COMET)) > 0) {
            USDT.approve(address(COMET), 0);
        }
        USDT.approve(address(COMET), amount);
        COMET.supply(address(USDT), amount);
    }

    /// @notice Rut USDT tu Compound ve recipient. Owner hoac relayer co the goi.
    function withdrawToRecipient(uint256 amount) external authorized {
        require(recipient != address(0));
        COMET.withdrawTo(recipient, address(USDT), amount);
    }

    function usdtBalance() external view returns (uint256) {
        return USDT.balanceOf(address(this));
    }

    function cUsdtBalance() external view returns (uint256) {
        return COMET.balanceOf(address(this));
    }
}
