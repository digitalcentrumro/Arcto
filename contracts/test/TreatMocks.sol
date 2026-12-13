// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// Test-only tokens for tests/treat-escrow.test.ts. Never deployed anywhere but the in-memory VM.
/// `mode` picks how transfer/transferFrom answer:
///   0 normal (returns true) · 1 returns false · 2 returns nothing (USDT style) · 3 reverts
///   4 fee on transfer (1 unit burned) · 5 returns 2 (not a clean bool)
/// A hook (target + calldata) is called from inside transfer/transferFrom to try re-entering the escrow.
contract MockUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public decimals = 6;
    uint8 public mode;
    address public hookTarget;
    bytes public hookData;
    bool public hookCalled;
    bool public hookSucceeded;
    bytes public hookRevert;

    function setMode(uint8 next) external { mode = next; }
    function setDecimals(uint8 next) external { decimals = next; }
    function setHook(address target, bytes calldata data) external { hookTarget = target; hookData = data; }
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external {
        _move(msg.sender, to, amount);
        _hook();
        _answer();
    }

    function transferFrom(address from, address to, uint256 amount) external {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        _hook();
        _answer();
    }

    // EIP-3009 receiveWithAuthorization, bytes-signature form, as Circle's USDC v2.2 (domain "USDC", version "2").
    bytes32 private constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("USDC"), keccak256("2"), block.chainid, address(this)
        ));
    }

    function receiveWithAuthorization(
        address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes calldata signature
    ) external {
        require(to == msg.sender, "caller must be the payee");
        require(block.timestamp > validAfter, "not yet valid");
        require(block.timestamp < validBefore, "expired");
        require(!authorizationState[from][nonce], "used");
        require(signature.length == 65, "sig");
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(),
            keccak256(abi.encode(RECEIVE_TYPEHASH, from, to, value, validAfter, validBefore, nonce))));
        address signer = ecrecover(digest, uint8(signature[64]), bytes32(signature[0:32]), bytes32(signature[32:64]));
        require(signer != address(0) && signer == from, "invalid signature");
        authorizationState[from][nonce] = true;
        _move(from, to, value);
        _hook();
        if (mode == 3) revert("token says no");
    }

    function _move(address from, address to, uint256 amount) private {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += mode == 4 ? amount - 1 : amount;
    }

    function _hook() private {
        if (hookTarget == address(0) || hookCalled) return;
        hookCalled = true;
        (bool ok, bytes memory ret) = hookTarget.call(hookData);
        hookSucceeded = ok;
        hookRevert = ret;
    }

    function _answer() private view {
        uint8 m = mode;
        if (m == 3) revert("token says no");
        if (m == 2) assembly { return(0, 0) }
        uint256 value = m == 1 ? 0 : (m == 5 ? 2 : 1);
        assembly {
            mstore(0, value)
            return(0, 32)
        }
    }
}

/// Circle CoreDepositWallet stand-in: depositFor pulls `amount` from the caller with transferFrom and records the
/// credit per (recipient, dex). `mode`: 0 normal · 1 reverts · 2 pulls one unit less · 3 pulls nothing but succeeds.
contract MockCDW {
    address public token;
    uint8 public mode;
    mapping(address => mapping(uint32 => uint256)) public credited;

    constructor(address usdc) { token = usdc; }
    function setMode(uint8 next) external { mode = next; }
    function setToken(address next) external { token = next; }

    function depositFor(address recipient, uint256 amount, uint32 destinationDex) external {
        require(mode != 1, "cdw paused");
        uint256 pull = mode == 2 ? amount - 1 : (mode == 3 ? 0 : amount);
        if (pull > 0) {
            (bool ok,) = token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), pull));
            require(ok, "pull");
        }
        credited[recipient][destinationDex] += amount;
    }
}
